// 0.27 file checkpoints: before an agent changes or replaces one of your files, Lotus keeps a copy of
// how it was. One button (under the reply, or Settings → Backup) puts every file the run touched back.
//
//   <Data>/checkpoints/<id>/index.json   { id, title, source, ref, created, restored?, files: [...] }
//   <Data>/checkpoints/<id>/f<n>         the copy of each file as it was before the first change
//
// One checkpoint per run (helpers share their parent's). Only the first change to a file in a run is
// copied, so "put back" always means "as it was before this run". A file the run created has no copy:
// putting back removes it. Putting files back is itself undoable: Lotus first keeps a checkpoint of how
// they are now ("Undo put back").

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface CheckpointFile {
  path: string;
  /** False: the file didn't exist before, so putting back removes it. */
  existed: boolean;
  bytes?: number;
  /** The copy's name inside the checkpoint folder. */
  copy?: string;
  /** Why no copy was kept (too big, couldn't be read). Putting back leaves this file as it is. */
  skipped?: string;
}

export interface Checkpoint {
  id: string;
  title: string;
  source?: string;
  ref?: string;
  created: number;
  /** When it was put back, and the checkpoint that undoes that. */
  restored?: number;
  undoId?: string;
  /** This checkpoint was made by putting another one back (its id). */
  undoes?: string;
  files: CheckpointFile[];
}

/** Files bigger than this are not copied (a note says so). */
export const MAX_COPY = 200 * 1024 ** 2;
/** Space all checkpoints may use; the oldest go first. */
export const MAX_TOTAL = 2 * 1024 ** 3;
export const KEEP_DAYS = 14;
export const KEEP_COUNT = 60;

const safeId = (id: string) => String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
const winLike = process.platform === 'win32' || process.platform === 'darwin';
const samePath = (a: string, b: string) => (winLike ? a.toLowerCase() === b.toLowerCase() : a === b);

export class Checkpoints {
  readonly root: string;
  constructor(dataDir: string, private now: () => number = Date.now) { this.root = join(dataDir, 'checkpoints'); }

  private dir(id: string) { return join(this.root, safeId(id)); }

  get(id: string): Checkpoint | null {
    try { return JSON.parse(readFileSync(join(this.dir(id), 'index.json'), 'utf8')) as Checkpoint; } catch { return null; }
  }

  private put(cp: Checkpoint) {
    mkdirSync(this.dir(cp.id), { recursive: true });
    writeFileSync(join(this.dir(cp.id), 'index.json'), JSON.stringify(cp, null, 1));
  }

  /**
   * Keeps a copy of each path as it is now, unless this checkpoint already has it. Returns how many new
   * files were noted (0 when every path was already covered).
   */
  save(id: string, paths: string[], meta: { title?: string; source?: string; ref?: string } = {}): number {
    if (!safeId(id) || !paths.length) return 0;
    const cp: Checkpoint = this.get(id) ?? { id: safeId(id), title: (meta.title ?? '').slice(0, 160), source: meta.source, ref: meta.ref, created: this.now(), files: [] };
    let added = 0;
    for (const p of paths) {
      if (!p || cp.files.some((f) => samePath(f.path, p))) continue;
      let st: ReturnType<typeof statSync> | null = null;
      try { st = statSync(p); } catch { st = null; }
      if (!st) { cp.files.push({ path: p, existed: false }); added++; continue; }
      if (st.isDirectory()) continue;
      if (st.size > MAX_COPY) { cp.files.push({ path: p, existed: true, bytes: st.size, skipped: 'too big to copy' }); added++; continue; }
      const copy = `f${cp.files.length}`;
      try {
        mkdirSync(this.dir(cp.id), { recursive: true });
        copyFileSync(p, join(this.dir(cp.id), copy));
        cp.files.push({ path: p, existed: true, bytes: st.size, copy });
      } catch (e) {
        cp.files.push({ path: p, existed: true, bytes: st.size, skipped: `couldn't be read (${(e as Error).message})` });
      }
      added++;
    }
    if (added) { this.put(cp); this.prune(cp.id); }
    return added;
  }

  /**
   * Puts every file back as it was. First keeps how they are now in a new checkpoint (returned as
   * undoId), so this can be undone the same way.
   */
  restore(id: string): { restored: number; removed: number; skipped: { path: string; why: string }[]; undoId: string } {
    const cp = this.get(id);
    if (!cp) throw new Error('That checkpoint is gone (checkpoints are kept for two weeks).');
    const undoId = `undo-${this.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const usable = cp.files.filter((f) => !f.skipped);
    this.save(undoId, usable.map((f) => f.path), { title: `Before putting back: ${cp.title}`, source: cp.source, ref: cp.ref });
    const u = this.get(undoId);
    if (u) { u.undoes = cp.id; this.put(u); }
    let restored = 0, removed = 0;
    const skipped: { path: string; why: string }[] = cp.files.filter((f) => f.skipped).map((f) => ({ path: f.path, why: f.skipped! }));
    for (const f of usable) {
      try {
        if (!f.existed) { if (existsSync(f.path)) { unlinkSync(f.path); removed++; } continue; }
        const src = join(this.dir(cp.id), f.copy ?? '');
        if (!f.copy || !existsSync(src)) { skipped.push({ path: f.path, why: 'its copy is missing' }); continue; }
        mkdirSync(dirname(f.path), { recursive: true });
        copyFileSync(src, f.path);
        restored++;
      } catch (e) { skipped.push({ path: f.path, why: (e as Error).message }); }
    }
    cp.restored = this.now();
    cp.undoId = undoId;
    this.put(cp);
    return { restored, removed, skipped, undoId };
  }

  list(limit = 50): Checkpoint[] {
    if (!existsSync(this.root)) return [];
    const out: Checkpoint[] = [];
    for (const d of readdirSync(this.root)) { const c = this.get(d); if (c) out.push(c); }
    return out.sort((a, b) => b.created - a.created).slice(0, limit);
  }

  remove(id: string): boolean {
    const d = this.dir(id);
    if (!safeId(id) || !existsSync(d)) return false;
    rmSync(d, { recursive: true, force: true });
    return true;
  }

  private size(id: string): number {
    let n = 0;
    try { for (const f of readdirSync(this.dir(id))) n += statSync(join(this.dir(id), f)).size; } catch { /* gone */ }
    return n;
  }

  /** Old checkpoints go: older than two weeks, more than 60, or over 2 GB together (never `keep`). */
  prune(keep?: string) {
    const all = this.list(10_000);
    const cutoff = this.now() - KEEP_DAYS * 86_400_000;
    let total = 0;
    all.forEach((c, i) => {
      if (c.id === keep) { total += this.size(c.id); return; }
      const sz = this.size(c.id);
      if (c.created < cutoff || i >= KEEP_COUNT || total + sz > MAX_TOTAL) this.remove(c.id);
      else total += sz;
    });
  }
}
