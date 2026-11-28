// 0.27 backup and restore: your whole Lotus setup in one file you can keep, copy to a USB stick or take
// to a new PC.
//
// A backup (.lotusbackup) is a gzipped tar file, so 7-Zip or any tar tool can open it too:
//   lotus-backup.json     what's inside (always first, so a backup can be checked without reading it all)
//   Data/lotus.db         chats, memory, tasks, routines, plugins, settings (a consistent copy: VACUUM INTO)
//   Data/…                skills and the rest of the data folder (not logs, checkpoints or the licence)
//   Studio/…              the Lotus Studio folder: images, voices, Work files, notes, avatars, exports.
//                         Models only when you ask (they are big and can be downloaded again); never
//                         Engines (Lotus downloads them), Backups or temporary folders.
// Saved keys (cloud and server keys, sign-in) stay out unless you tick "Include saved keys".
//
// Restoring first makes a backup of how things are now ("before restore"), then puts the files back and
// copies the database's contents into the running one, so no restart is needed (the windows reload).

import { Database } from 'bun:sqlite';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { createGunzip, createGzip } from 'node:zlib';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { openDb, schemaVersion, SCHEMA_VERSION, type Db } from './db';
import { kvGet } from './kv';

export const BACKUP_EXT = '.lotusbackup';
export const MANIFEST = 'lotus-backup.json';
export const BACKUP_FORMAT = 1;
/** kv keys that hold secrets: left out unless the user includes saved keys. */
export const SECRET_KEYS = ['lotus.engineAuth.v1', 'lotus.account.v1'];
/** kv keys that describe this PC, kept as they are when restoring. */
export const MACHINE_KEYS = ['lotus.setup.v1'];
/** Never in a backup: the licence is tied to the PC it was activated on. */
const DATA_SKIP = new Set(['lotus.db', 'lotus.db-wal', 'lotus.db-shm', 'logs', 'checkpoints', 'backup-tmp', 'restore-tmp', 'licence.json', 'trial.json']);
const STUDIO_SKIP_TOP = new Set(['engines', 'backups']);
const SKIP_ANYWHERE = new Set(['.browser', '.video', 'gpt-sovits-temp', '.cache', 'node_modules']);

export interface BackupManifest {
  format: number;
  app: 'Lotus';
  /** The core's version and database schema that made it. */
  core: string;
  schema: number;
  created: number;
  kind: 'manual' | 'automatic' | 'before-restore';
  includes: { models: boolean; keys: boolean };
  /** What it holds, for the restore screen. */
  counts: { chats: number; memories: number; tasks: number; routines: number; files: number };
  bytes: number;
}

export interface BackupOptions { models?: boolean; keys?: boolean; kind?: BackupManifest['kind'] }
export type Progress = (p: { done: number; total: number; file?: string }) => void;

// ── tar ─────────────────────────────────────────────────────────────────────

const octal = (n: number, len: number) => `${n.toString(8).padStart(len - 1, '0')}\0`;

function header(name: string, size: number, type: '0' | '5' | 'x', mtime: number): Buffer {
  const h = Buffer.alloc(512);
  const nameBytes = Buffer.from(name, 'utf8');
  h.write(nameBytes.length <= 100 ? name : `pax/${basename(name).slice(0, 80)}`, 0, 100, 'utf8');
  h.write(octal(type === '5' ? 0o755 : 0o644, 8), 100);
  h.write(octal(0, 8), 108);
  h.write(octal(0, 8), 116);
  h.write(size < 0o77777777777 ? octal(size, 12) : octal(0, 12), 124);
  h.write(octal(Math.floor(mtime / 1000), 12), 136);
  h.write('        ', 148);
  h.write(type, 156);
  h.write('ustar\u000000', 257, 'latin1');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return h;
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  const bl = Buffer.byteLength(body, 'utf8');
  let d = String(bl).length;
  while (String(bl + d).length !== d) d++;
  return `${bl + d}${body}`;
}

/** The tar blocks that start an entry (a PAX header first when the name is long or the size huge). */
export function entryHead(name: string, size: number, type: '0' | '5', mtime: number): Buffer {
  const needsPax = Buffer.byteLength(name, 'utf8') > 100 || /[^\x20-\x7e]/.test(name) || size >= 0o77777777777;
  const h = header(name, size, type, mtime);
  if (!needsPax) return h;
  const recs = Buffer.from(paxRecord('path', name) + (size >= 0o77777777777 ? paxRecord('size', String(size)) : ''), 'utf8');
  const pad = Buffer.alloc((512 - (recs.length % 512)) % 512);
  return Buffer.concat([header(`PaxHeaders/${basename(name).slice(0, 80)}`, recs.length, 'x', mtime), recs, pad, h]);
}

const zeroPad = (n: number) => Buffer.alloc((512 - (n % 512)) % 512);

export interface TarEntry { path: string; size: number; type: 'file' | 'dir' }
export interface Sink { write(b: Buffer): Promise<void> | void; end(): Promise<void> | void }
class StopParse extends Error {}

const field = (h: Buffer, off: number, len: number) => { const s = h.subarray(off, off + len); const z = s.indexOf(0); return (z < 0 ? s : s.subarray(0, z)).toString('utf8'); };
const num = (h: Buffer, off: number, len: number) => {
  if (h[off] & 0x80) { let n = 0; for (let i = off + 1; i < off + len; i++) n = n * 256 + h[i]; return n; }
  return parseInt(field(h, off, len).trim() || '0', 8) || 0;
};

/** Reads a tar stream. `onEntry` returns where a file's bytes go (or null to skip it). */
export async function parseTar(src: AsyncIterable<Buffer | Uint8Array>, onEntry: (e: TarEntry) => Promise<Sink | null> | Sink | null): Promise<void> {
  let pending = Buffer.alloc(0);
  let remaining = 0, padding = 0;
  let sink: Sink | null = null;
  let pax: Record<string, string> = {};
  let paxBuf: Buffer[] | null = null;
  let ended = false;
  const finishEntry = async () => {
    if (paxBuf) {
      const all = Buffer.concat(paxBuf);
      paxBuf = null;
      // Records are "<length in bytes> key=value\n".
      let i = 0;
      while (i < all.length) {
        const sp = all.indexOf(0x20, i);
        if (sp < 0) break;
        const len = parseInt(all.subarray(i, sp).toString('latin1'), 10);
        if (!(len > 0)) break;
        const kv = all.subarray(sp + 1, i + len).toString('utf8').replace(/\n$/, '');
        const eq = kv.indexOf('=');
        if (eq > 0) pax[kv.slice(0, eq)] = kv.slice(eq + 1);
        i += len;
      }
      return;
    }
    if (sink) { const s = sink; sink = null; await s.end(); }
  };
  for await (const raw of src) {
    if (ended) break;
    let chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if (pending.length) { chunk = Buffer.concat([pending, chunk]); pending = Buffer.alloc(0); }
    let off = 0;
    while (off < chunk.length) {
      if (remaining > 0) {
        const n = Math.min(remaining, chunk.length - off);
        const part = chunk.subarray(off, off + n);
        if (paxBuf) paxBuf.push(Buffer.from(part));
        else if (sink) await sink.write(part);
        off += n; remaining -= n;
        if (remaining === 0) await finishEntry();
        continue;
      }
      if (padding > 0) { const n = Math.min(padding, chunk.length - off); off += n; padding -= n; continue; }
      if (chunk.length - off < 512) { pending = Buffer.from(chunk.subarray(off)); break; }
      const h = chunk.subarray(off, off + 512);
      off += 512;
      if (h.every((b) => b === 0)) { ended = true; break; }
      const type = String.fromCharCode(h[156] || 48);
      const prefix = field(h, 345, 155);
      const name = pax.path ?? (prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
      const size = pax.size ? Number(pax.size) : num(h, 124, 12);
      remaining = size;
      padding = (512 - (size % 512)) % 512;
      if (type === 'x') { paxBuf = []; if (!size) await finishEntry(); continue; }
      pax = {};
      if (type === '0' || type === '5' || type === '\0') {
        try { sink = await onEntry({ path: name.replace(/\/+$/, ''), size, type: type === '5' ? 'dir' : 'file' }); }
        catch (e) { if (e instanceof StopParse) return; throw e; }
      } else sink = null;
      if (!size) await finishEntry();
    }
  }
  if (remaining > 0 || paxBuf) throw new Error('This backup file is cut short (it may not have finished copying).');
}

// ── what goes in ────────────────────────────────────────────────────────────

interface FileItem { abs: string; name: string; size: number; mtime: number }

const realOr = (p: string) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
const winLike = process.platform === 'win32' || process.platform === 'darwin';
const same = (a: string, b: string) => (winLike ? a.toLowerCase() === b.toLowerCase() : a === b);
const isInside = (root: string, p: string) => { const r = relative(root, p); return r === '' || (!!r && !isAbsolute(r) && r.split(sep)[0] !== '..'); };

function walkFiles(root: string, prefix: string, skip: (rel: string, name: string, isDir: boolean) => boolean, out: FileItem[], rel = '') {
  let entries: import('node:fs').Dirent[];
  try { entries = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    const isDir = e.isDirectory();
    if (skip(r, e.name, isDir)) continue;
    if (isDir) { walkFiles(root, prefix, skip, out, r); continue; }
    if (!e.isFile()) continue;
    try { const st = statSync(join(root, r)); out.push({ abs: join(root, r), name: `${prefix}/${r}`, size: st.size, mtime: st.mtimeMs }); } catch { /* gone */ }
  }
}

/** Every file a backup would hold (besides the database copy), with its size. */
export function backupFiles(o: { studio: string; dataDir: string; out?: string }, opts: BackupOptions = {}): { files: FileItem[]; modelsBytes: number } {
  const files: FileItem[] = [];
  const dataReal = realOr(o.dataDir);
  const outReal = o.out ? realOr(o.out) : null;
  walkFiles(o.dataDir, 'Data', (rel, name) => !rel.includes('/') && DATA_SKIP.has(name.toLowerCase()), files);
  let modelsBytes = 0;
  const models: FileItem[] = [];
  walkFiles(o.studio, 'Studio', (rel, name, isDir) => {
    const top = !rel.includes('/');
    const low = name.toLowerCase();
    if (SKIP_ANYWHERE.has(low)) return true;
    if (isDir && same(realOr(join(o.studio, rel)), dataReal)) return true;
    if (isDir && outReal && same(realOr(join(o.studio, rel)), outReal)) return true;
    if (top && STUDIO_SKIP_TOP.has(low)) return true;
    if (!isDir && low.endsWith(BACKUP_EXT)) return true;
    return false;
  }, files);
  const kept = files.filter((f) => {
    if (!/^Studio\/Models\//i.test(f.name)) return true;
    modelsBytes += f.size;
    models.push(f);
    return false;
  });
  return { files: opts.models ? [...kept, ...models] : kept, modelsBytes };
}

function counts(sql: Database): BackupManifest['counts'] {
  const one = (q: string) => { try { return Number((sql.query(q).get() as { n: number } | null)?.n ?? 0); } catch { return 0; } };
  let chats = 0;
  try { const v = (sql.query("SELECT value FROM kv WHERE key = 'lotus.sessions.v1'").get() as { value: string } | null)?.value; const l = v ? JSON.parse(v) : []; chats = Array.isArray(l) ? l.length : 0; } catch { chats = 0; }
  return { chats, memories: one('SELECT count(*) AS n FROM memories'), tasks: one('SELECT count(*) AS n FROM tasks'), routines: one('SELECT count(*) AS n FROM routines'), files: 0 };
}

const stamp = (t: number) => { const d = new Date(t); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}`; };
const KIND_NOTE: Record<BackupManifest['kind'], string> = { manual: '', automatic: ' (automatic)', 'before-restore': ' (before restore)' };
export const backupName = (t: number, kind: BackupManifest['kind']) => `Lotus backup ${stamp(t)}${KIND_NOTE[kind]}${BACKUP_EXT}`;

/** Writes with backpressure. */
function writer(stream: NodeJS.WritableStream) {
  return (b: Buffer) => new Promise<void>((done, fail) => {
    const onErr = (e: Error) => fail(e);
    stream.once('error', onErr);
    const ok = stream.write(b, () => undefined);
    const fin = () => { stream.removeListener('error', onErr); done(); };
    if (ok) fin(); else stream.once('drain', fin);
  });
}

/**
 * Makes a backup in `folder` (or at `file`). The database is copied with VACUUM INTO, so a chat saved
 * while the backup runs can't leave it half-written.
 */
export async function createBackup(o: { db: Db; studio: string; version: string; folder?: string; file?: string; now?: number; signal?: AbortSignal; progress?: Progress }, opts: BackupOptions = {}): Promise<{ path: string; manifest: BackupManifest }> {
  const now = o.now ?? Date.now();
  const kind = opts.kind ?? 'manual';
  const folder = o.file ? dirname(o.file) : (o.folder || join(o.studio, 'Backups'));
  mkdirSync(folder, { recursive: true });
  // Never over an existing backup (two in the same minute, or restoring a "before restore" backup).
  let path = o.file ?? join(folder, backupName(now, kind));
  for (let n = 2; !o.file && existsSync(path); n++) path = join(folder, backupName(now, kind).replace(BACKUP_EXT, ` ${n}${BACKUP_EXT}`));
  const tmpDir = join(o.db.dir, 'backup-tmp');
  rmSync(tmpDir, { recursive: true, force: true });
  mkdirSync(tmpDir, { recursive: true });
  const snap = join(tmpDir, 'lotus.db');
  const part = `${path}.part`;
  try {
    o.db.sql.run(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
    const s = new Database(snap);
    if (!opts.keys) for (const k of SECRET_KEYS) s.query('DELETE FROM kv WHERE key = ?').run(k);
    const c = counts(s);
    s.run('PRAGMA journal_mode = DELETE');
    s.close();
    const { files } = backupFiles({ studio: o.studio, dataDir: o.db.dir, out: folder }, opts);
    const dbSize = statSync(snap).size;
    const total = dbSize + files.reduce((n, f) => n + f.size, 0);
    const manifest: BackupManifest = { format: BACKUP_FORMAT, app: 'Lotus', core: o.version, schema: schemaVersion(o.db), created: now, kind, includes: { models: !!opts.models, keys: !!opts.keys }, counts: { ...c, files: files.length }, bytes: total };

    const out = createWriteStream(part);
    const gz = createGzip({ level: opts.models ? 1 : 6 });
    gz.pipe(out);
    const write = writer(gz);
    const closed = new Promise<void>((done, fail) => { out.on('close', () => done()); out.on('error', fail); gz.on('error', fail); });
    const mbuf = Buffer.from(JSON.stringify(manifest, null, 1), 'utf8');
    await write(entryHead(MANIFEST, mbuf.length, '0', now)); await write(mbuf); await write(zeroPad(mbuf.length));
    let done = 0;
    const addFile = async (abs: string, name: string, mtime: number) => {
      if (o.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      let size: number;
      try { size = statSync(abs).size; } catch { return; } // removed since the list was made
      await write(entryHead(name, size, '0', mtime));
      let sent = 0;
      for await (const chunk of createReadStream(abs, { highWaterMark: 1024 * 1024 })) {
        if (o.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
        let b = chunk as Buffer;
        if (sent + b.length > size) b = b.subarray(0, size - sent); // the file grew while being copied
        sent += b.length;
        await write(b);
        done += b.length;
        o.progress?.({ done, total, file: name });
        if (sent >= size) break;
      }
      if (sent < size) await write(Buffer.alloc(size - sent)); // it shrank: keep the archive readable
      await write(zeroPad(size));
    };
    await addFile(snap, 'Data/lotus.db', now);
    for (const f of files) await addFile(f.abs, f.name, f.mtime);
    await write(Buffer.alloc(1024));
    gz.end();
    await closed;
    renameSync(part, path);
    o.progress?.({ done: total, total });
    return { path, manifest };
  } catch (e) {
    try { unlinkSync(part); } catch { /* not written */ }
    throw e;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

const tarStream = (file: string) => createReadStream(file).pipe(createGunzip());

/** What a backup holds, read from its first entry (fast, whatever its size). */
export async function inspectBackup(file: string): Promise<BackupManifest> {
  if (!existsSync(file)) throw new Error('That backup file is not there any more.');
  let found: BackupManifest | null = null;
  const src = tarStream(file);
  try {
    await parseTar(src as AsyncIterable<Buffer>, (e) => {
      if (e.path !== MANIFEST) throw new Error('This isn’t a Lotus backup (it doesn’t start with lotus-backup.json).');
      const parts: Buffer[] = [];
      return { write: (b) => { parts.push(Buffer.from(b)); }, end: () => { found = JSON.parse(Buffer.concat(parts).toString('utf8')); throw new StopParse(); } };
    });
  } catch (e) {
    if (!(e instanceof StopParse)) {
      if (/incorrect header|unexpected end|invalid/i.test((e as Error).message)) throw new Error('This isn’t a Lotus backup, or the file is damaged.');
      throw e;
    }
  } finally { src.destroy(); }
  const m = found as BackupManifest | null;
  if (!m || m.app !== 'Lotus') throw new Error('This isn’t a Lotus backup.');
  if (m.format > BACKUP_FORMAT || m.schema > SCHEMA_VERSION) throw new Error('This backup was made by a newer Lotus. Update Lotus first, then restore it.');
  return m;
}

/** A path from inside a backup, made safe: relative, no "..", inside `root`. */
export function safeTarget(root: string, rel: string): string | null {
  const clean = rel.replace(/\\/g, '/').split('/').filter((x) => x && x !== '.');
  if (!clean.length || clean.some((x) => x === '..' || x.includes(':') || /[\u0000-\u001f]/.test(x))) return null;
  const abs = resolve(root, ...clean);
  return isInside(resolve(root), abs) ? abs : null;
}

function fileSink(path: string): Sink {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.restoring`;
  const s = createWriteStream(tmp);
  const write = writer(s);
  return {
    write,
    end: () => new Promise<void>((done, fail) => { s.end(() => { try { renameSync(tmp, path); done(); } catch (e) { fail(e); } }); }),
  };
}

const SHADOW = /_(data|idx|content|docsize|config)$/;

/** Copies every table's rows from the restored database into the running one (same schema after migrations). */
export function mergeDatabase(db: Db, fromDir: string, o: { keys: boolean }): void {
  const restored = openDb(fromDir); // runs migrations, so an older backup gets today's tables
  const keep: Record<string, string> = {};
  const settingsNow = kvGet(db, 'lotus.settings.v1');
  for (const k of [...MACHINE_KEYS, ...(o.keys ? [] : SECRET_KEYS)]) { const v = kvGet(db, k); if (v !== null) keep[k] = v; }
  restored.sql.close();
  const path = join(fromDir, 'lotus.db');
  db.sql.run('PRAGMA foreign_keys = OFF');
  db.sql.run(`ATTACH DATABASE '${path.replace(/'/g, "''")}' AS r`);
  try {
    db.sql.transaction(() => {
      const tables = db.sql.query<{ name: string }, []>("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name).filter((n) => !(/_fts_/.test(n) && SHADOW.test(n)));
      const theirs = new Set(db.sql.query<{ name: string }, []>("SELECT name FROM r.sqlite_master WHERE type = 'table'").all().map((t) => t.name));
      for (const t of tables) {
        if (!theirs.has(t)) continue;
        const cols = (s: 'main' | 'r') => db.sql.query<{ name: string }, []>(`PRAGMA ${s}.table_info("${t}")`).all().map((c) => c.name);
        const mine = cols('main');
        const other = new Set(cols('r'));
        const shared = mine.filter((c) => other.has(c)).map((c) => `"${c}"`).join(', ');
        if (!shared) continue;
        db.sql.run(`DELETE FROM main."${t}"`);
        db.sql.run(`INSERT INTO main."${t}" (${shared}) SELECT ${shared} FROM r."${t}"`);
      }
      const put = db.sql.query('INSERT INTO kv(key, value, updated) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated = excluded.updated');
      for (const [k, v] of Object.entries(keep)) put.run(k, v, Date.now());
      // Where Lotus Studio is on this PC stays as it is (the backup may come from another PC).
      if (settingsNow) {
        try {
          const now = JSON.parse(settingsNow);
          const back = JSON.parse(kvGet(db, 'lotus.settings.v1') || '{}');
          if (now.lotusFolderPath) back.lotusFolderPath = now.lotusFolderPath;
          put.run('lotus.settings.v1', JSON.stringify(back), Date.now());
        } catch { /* keep the backup's */ }
      }
    })();
  } finally {
    db.sql.run('DETACH DATABASE r');
    db.sql.run('PRAGMA foreign_keys = ON');
  }
}

/**
 * Restores a backup. Makes a "before restore" backup first (returned as `safety`), then writes the
 * files and merges the database.
 */
export async function restoreBackup(o: { db: Db; studio: string; version: string; file: string; safetyFolder?: string; progress?: Progress; now?: number }): Promise<{ manifest: BackupManifest; files: number; safety: string | null }> {
  const manifest = await inspectBackup(o.file);
  let safety: string | null = null;
  // A copy of how things are now, so a restore can be undone the same way.
  safety = (await createBackup({ db: o.db, studio: o.studio, version: o.version, folder: o.safetyFolder, now: o.now }, { kind: 'before-restore', keys: true })).path;
  const tmp = join(o.db.dir, 'restore-tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  let files = 0, done = 0, gotDb = false;
  try {
    await parseTar(tarStream(o.file) as AsyncIterable<Buffer>, (e) => {
      if (e.type === 'dir' || e.path === MANIFEST) return null;
      let target: string | null = null;
      if (e.path === 'Data/lotus.db') { target = join(tmp, 'lotus.db'); gotDb = true; }
      else if (e.path.startsWith('Data/')) {
        const rel = e.path.slice(5);
        if (DATA_SKIP.has(rel.split('/')[0].toLowerCase())) return null;
        target = safeTarget(o.db.dir, rel);
      } else if (e.path.startsWith('Studio/')) target = safeTarget(o.studio, e.path.slice(7));
      if (!target) return null;
      files++;
      const sink = fileSink(target);
      return { write: (b) => { done += b.length; o.progress?.({ done, total: manifest.bytes, file: e.path }); return sink.write(b); }, end: () => sink.end() };
    });
    if (!gotDb) throw new Error('This backup has no database in it, so nothing was restored.');
    mergeDatabase(o.db, tmp, { keys: manifest.includes.keys });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { manifest, files, safety };
}

// ── the backups folder and automatic backups ─────────────────────────────────

export const BACKUP_KEY = 'lotus.backup.v1';
export interface BackupPrefs { auto: 'off' | 'daily' | 'weekly'; keep: number; folder: string; models: boolean; keys: boolean; last?: number; lastError?: string; lastPath?: string }

export function readPrefs(db: Db): BackupPrefs {
  let s: Partial<BackupPrefs> = {};
  try { s = JSON.parse(kvGet(db, BACKUP_KEY) || '{}'); } catch { /* defaults */ }
  return {
    auto: s.auto === 'off' || s.auto === 'daily' || s.auto === 'weekly' ? s.auto : 'weekly',
    keep: typeof s.keep === 'number' && s.keep >= 1 ? Math.min(20, Math.floor(s.keep)) : 3,
    folder: typeof s.folder === 'string' ? s.folder : '',
    models: s.models === true, keys: s.keys === true,
    last: typeof s.last === 'number' ? s.last : undefined,
    lastError: typeof s.lastError === 'string' ? s.lastError : undefined,
    lastPath: typeof s.lastPath === 'string' ? s.lastPath : undefined,
  };
}

/** Is an automatic backup due? */
export function backupDue(p: Pick<BackupPrefs, 'auto' | 'last'>, now: number): boolean {
  if (p.auto === 'off') return false;
  const every = (p.auto === 'daily' ? 1 : 7) * 86_400_000;
  return !p.last || now - p.last >= every - 30 * 60_000;
}

export interface BackupFile { path: string; name: string; bytes: number; created: number; kind: BackupManifest['kind'] }

export function listBackups(folder: string): BackupFile[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((f) => f.toLowerCase().endsWith(BACKUP_EXT)).map((f) => {
    const st = statSync(join(folder, f));
    const kind: BackupManifest['kind'] = /\(automatic\)/.test(f) ? 'automatic' : /\(before restore\)/.test(f) ? 'before-restore' : 'manual';
    return { path: join(folder, f), name: f, bytes: st.size, created: st.mtimeMs, kind };
  }).sort((a, b) => b.created - a.created);
}

/** Old automatic backups go (the newest `keep` stay); "before restore" ones keep the newest 2. Yours are never removed. */
export function pruneBackups(folder: string, keep: number): string[] {
  const all = listBackups(folder);
  const gone: string[] = [];
  const drop = (kind: BackupManifest['kind'], n: number) => all.filter((b) => b.kind === kind).slice(n).forEach((b) => { try { unlinkSync(b.path); gone.push(b.path); } catch { /* in use */ } });
  drop('automatic', keep);
  drop('before-restore', 2);
  return gone;
}
