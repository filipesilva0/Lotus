// 0.27 safety net, as the core serves it: backups (made by hand or on a schedule), restore, and file
// checkpoints. Progress goes to every window as { type: 'backup', op, done, total, file? } events, and a
// finished restore as { type: 'restored' } (the windows reload to show it).
//
// RPC:
//   backup_prefs                           → the settings (lotus.backup.v1) and the folder used
//   backup_estimate { models? }            → { bytes, files, modelsBytes }
//   backup_create   { models?, keys?, file? } → { path, manifest }
//   backup_list                            → backups in the folder, newest first
//   backup_inspect  { file }               → what a backup holds
//   backup_restore  { file }               → { manifest, files, safety }
//   checkpoint_list { limit? } · checkpoint_get { id } · checkpoint_restore { id } · checkpoint_delete { id }

import { join } from 'node:path';
import type { Db } from './db';
import { kvApply } from './kv';
import { BACKUP_KEY, backupDue, backupFiles, createBackup, inspectBackup, listBackups, pruneBackups, readPrefs, restoreBackup, type BackupPrefs } from './backup';
import { Checkpoints } from './checkpoints';

type Json = Record<string, unknown>;

export class SafetyService {
  readonly checkpoints: Checkpoints;
  private busy: string | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(private o: { db: Db; studio: string; version: string; broadcast: (e: Json) => void; log?: (m: string) => void; now?: () => number }) {
    this.checkpoints = new Checkpoints(o.db.dir, o.now);
  }

  folder(p: BackupPrefs = readPrefs(this.o.db)): string { return p.folder || join(this.o.studio, 'Backups'); }

  private savePrefs(patch: Partial<BackupPrefs>) {
    const next = { ...readPrefs(this.o.db), ...patch };
    const done = kvApply(this.o.db, { set: { [BACKUP_KEY]: JSON.stringify(next) }, remove: [] });
    this.o.broadcast({ type: 'kv', ...done, origin: 'core' });
  }

  private async exclusive<T>(what: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error(`Lotus is already ${this.busy}. Wait for it to finish.`);
    this.busy = what;
    try { return await fn(); } finally { this.busy = null; }
  }

  private progress(op: 'create' | 'restore') {
    let last = 0;
    return (p: { done: number; total: number; file?: string }) => {
      const now = Date.now();
      if (p.done < p.total && now - last < 250) return;
      last = now;
      this.o.broadcast({ type: 'backup', op, done: p.done, total: p.total, file: p.file });
    };
  }

  async backup(opts: { models?: boolean; keys?: boolean; file?: string; kind?: 'manual' | 'automatic' } = {}) {
    return this.exclusive('making a backup', async () => {
      const prefs = readPrefs(this.o.db);
      try {
        const r = await createBackup({ db: this.o.db, studio: this.o.studio, version: this.o.version, folder: this.folder(prefs), file: opts.file, now: this.o.now?.(), progress: this.progress('create') }, { models: opts.models, keys: opts.keys, kind: opts.kind ?? 'manual' });
        this.savePrefs({ last: r.manifest.created, lastPath: r.path, lastError: undefined });
        pruneBackups(this.folder(prefs), prefs.keep);
        this.o.broadcast({ type: 'backup', op: 'create', done: r.manifest.bytes, total: r.manifest.bytes, finished: true, path: r.path });
        return r;
      } catch (e) {
        const msg = (e as Error).message;
        this.o.broadcast({ type: 'backup', op: 'create', finished: true, error: msg });
        if (opts.kind === 'automatic') this.savePrefs({ lastError: msg });
        throw e;
      }
    });
  }

  async restore(file: string) {
    return this.exclusive('restoring a backup', async () => {
      try {
        const r = await restoreBackup({ db: this.o.db, studio: this.o.studio, version: this.o.version, file, safetyFolder: this.folder(), progress: this.progress('restore'), now: this.o.now?.() });
        this.o.broadcast({ type: 'backup', op: 'restore', finished: true });
        this.o.broadcast({ type: 'restored', safety: r.safety });
        return r;
      } catch (e) {
        this.o.broadcast({ type: 'backup', op: 'restore', finished: true, error: (e as Error).message });
        throw e;
      }
    });
  }

  /** Automatic backups: checked two minutes after start, then every hour. */
  start() {
    const tick = () => {
      const p = readPrefs(this.o.db);
      if (this.busy || !backupDue(p, this.o.now?.() ?? Date.now())) return;
      this.backup({ models: p.models, keys: p.keys, kind: 'automatic' }).then((r) => this.o.log?.(`automatic backup: ${r.path}`)).catch((e) => this.o.log?.(`automatic backup failed: ${(e as Error).message}`));
    };
    const first = setTimeout(tick, 120_000);
    const hourly = setInterval(tick, 3_600_000);
    for (const t of [first, hourly] as { unref?: () => void }[]) t.unref?.();
    this.timers.push(first, hourly as unknown as ReturnType<typeof setTimeout>);
  }

  stop() { for (const t of this.timers) { clearTimeout(t); clearInterval(t as unknown as ReturnType<typeof setInterval>); } this.timers = []; }

  async rpc(method: string, a: Json): Promise<{ found: boolean; value?: unknown }> {
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    switch (method) {
      case 'backup_prefs': return { found: true, value: { ...readPrefs(this.o.db), folderUsed: this.folder(), busy: this.busy } };
      case 'backup_estimate': {
        const { files, modelsBytes } = backupFiles({ studio: this.o.studio, dataDir: this.o.db.dir, out: this.folder() }, { models: a.models === true });
        let dbBytes = 0;
        try { dbBytes = Bun.file(this.o.db.path).size; } catch { /* none */ }
        return { found: true, value: { bytes: dbBytes + files.reduce((n, f) => n + f.size, 0), files: files.length + 1, modelsBytes } };
      }
      case 'backup_create': return { found: true, value: await this.backup({ models: a.models === true, keys: a.keys === true, file: str(a.file) || undefined }) };
      case 'backup_list': return { found: true, value: listBackups(this.folder()) };
      case 'backup_inspect': return { found: true, value: await inspectBackup(str(a.file)) };
      case 'backup_restore': return { found: true, value: await this.restore(str(a.file)) };
      case 'checkpoint_list': return { found: true, value: this.checkpoints.list(typeof a.limit === 'number' ? a.limit : 50) };
      case 'checkpoint_get': return { found: true, value: this.checkpoints.get(str(a.id)) };
      case 'checkpoint_restore': {
        const r = this.checkpoints.restore(str(a.id));
        this.o.broadcast({ type: 'checkpoint', id: str(a.id), restored: true, undoId: r.undoId });
        return { found: true, value: r };
      }
      case 'checkpoint_delete': return { found: true, value: this.checkpoints.remove(str(a.id)) };
      default: return { found: false };
    }
  }
}
