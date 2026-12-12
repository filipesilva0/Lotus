// files.list / files.read / files.search / files.write, confined to the folders the user allowed
// (Settings → Tools, the chat's attached folder, and the Lotus Studio folder). Paths are resolved
// through symlinks before the check, so a link can't lead outside.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Tool, ToolCtx } from '../agent/types';

export const SKIP_DIRS = new Set(['.git', '.hg', '.svn', 'node_modules', 'target', 'dist', 'build', 'out', '.next', '__pycache__', '.venv', 'venv', '.cache', 'coverage', '.idea', '.vs', '.vscode', 'bin', 'obj', '$recycle.bin', 'system volume information', 'appdata']);
const MAX_READ = 60_000;
const MAX_WRITE = 2 * 1024 * 1024;

const winLike = process.platform === 'win32' || process.platform === 'darwin';
const same = (a: string, b: string) => (winLike ? a.toLowerCase() === b.toLowerCase() : a === b);

function real(p: string): string {
  try { return realpathSync.native(p); } catch { return resolve(p); }
}

/** Is `p` (absolute, real) inside `root` (absolute, real)? */
export function inside(root: string, p: string): boolean {
  const r = relative(root, p);
  if (r === '') return true;
  if (isAbsolute(r)) return false;
  const first = r.split(sep)[0];
  return first !== '..' && !same(first, '..');
}

/** Does the path name one of the allowed folders ("Lotus Studio/notes.md")? */
const mentionsFolder = (p: string, folders: string[]) => {
  const parts = p.replace(/\\/g, '/').split('/').map((x) => x.toLowerCase());
  return folders.some((f) => parts.includes(basename(f).toLowerCase()));
};

/**
 * Resolves what the model wrote ("notes/todo.md", "C:\\Users\\…", "~/Documents/x") to a real path
 * inside one of the allowed folders, or explains why not. Relative paths start in the first folder.
 */
export function resolveInFolders(folders: string[], raw: unknown, forWrite = false): { path: string; root: string } | { error: string } {
  if (!folders.length) return { error: 'No folders are open to Lotus. Add one in Settings → Tools.' };
  let p = String(raw ?? '').trim().replace(/^["']|["']$/g, '');
  if (!p || p === '.' || p === './') p = folders[0];
  if (p.includes('\0')) return { error: 'That path is not valid.' };
  // Seen with nemotron (task 26): paths with a stray line break inside. Never guess what was meant.
  if (/[\x00-\x1f]/.test(p)) return { error: 'That path has a line break or another control character in it. Give the path on one line.' };
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = join(homedir(), p.slice(1));
  const abs = isAbsolute(p) ? resolve(p) : resolve(folders[0], p);
  // For a new file, check the nearest folder that exists (so a link in the parent can't escape).
  let probe = abs;
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  const realProbe = real(probe);
  const target = forWrite && probe !== abs ? join(realProbe, relative(probe, abs)) : real(abs);
  // "C:\\…" off Windows is a made-up absolute path, not a file name.
  const foreignAbs = process.platform !== 'win32' && /^[a-z]:[\\/]/i.test(p);
  let direct: { path: string; root: string } | null = null;
  if (!foreignAbs) for (const f of folders) {
    const root = real(f);
    if (inside(root, realProbe) && inside(root, target)) { direct = { path: target, root }; break; }
  }
  if (direct && (existsSync(abs) || !mentionsFolder(p, folders))) return direct;
  // Small models invent where a folder is ("/path/to/Lotus Studio/notes.md", "C:\\Program Files\\Lotus Studio").
  // If a path that doesn't exist names an allowed folder, use that folder.
  if (foreignAbs || !existsSync(abs)) {
    const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
    for (const f of folders) {
      const name = basename(f).toLowerCase();
      const i = parts.findIndex((x) => x.toLowerCase() === name);
      if (i < 0) continue;
      const again = resolveInFolders([f], parts.slice(i + 1).join('/') || '.', forWrite);
      if ('path' in again) return again;
    }
  }
  if (direct) return direct;
  return { error: `${p} is outside the folders Lotus may use (${folders.join(', ')}). Ask the user to add it in Settings → Tools.` };
}

const isText = (buf: Buffer) => !buf.subarray(0, 8000).includes(0);
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

function walk(dir: string, depth: number, max: number, onEntry: (full: string, isDir: boolean, size: number, level: number) => boolean | void, level = 0): number {
  let n = 0;
  let entries: import('node:fs').Dirent[];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const e of entries) {
    if (n >= max) break;
    if (e.isSymbolicLink()) continue;
    const full = join(dir, e.name);
    const isDir = e.isDirectory();
    let size = 0;
    if (!isDir) { try { size = statSync(full).size; } catch { continue; } }
    n++;
    if (onEntry(full, isDir, size, level) === false) return n;
    if (isDir && level + 1 < depth && !SKIP_DIRS.has(e.name.toLowerCase()) && !e.name.startsWith('.')) n += walk(full, depth, max - n, onEntry, level + 1);
  }
  return n;
}

const folderNote = (ctx: ToolCtx) => `Folders you can use: ${ctx.folders.join(', ')}`;

export const filesList: Tool = {
  name: 'files.list', label: 'Listing a folder', risk: 'read',
  description: 'List the files and folders in a folder the user allowed. Use before reading or when asked what is in a folder.',
  parameters: { type: 'object', properties: {
    path: { type: 'string', description: 'Folder path relative to the main folder (e.g. "projects"), or absolute. Leave empty for the main folder.' },
    depth: { type: 'integer', description: 'How many levels down (1 to 3, default 1).' },
  } },
  describe: (a) => `List ${String(a.path || 'the main folder')}`,
  async run(a, ctx) {
    const r = resolveInFolders(ctx.folders, a.path);
    if ('error' in r) return { ok: false, text: `${r.error}`, summary: r.error };
    let st; try { st = statSync(r.path); } catch { return { ok: false, text: `${r.path} does not exist. ${folderNote(ctx)}`, summary: 'Folder not found' }; }
    if (!st.isDirectory()) return { ok: false, text: `${r.path} is a file, not a folder. Use files.read.`, summary: 'Not a folder' };
    const depth = Math.max(1, Math.min(3, Number(a.depth) || 1));
    const lines: string[] = [];
    let files = 0, dirs = 0;
    const n = walk(r.path, depth, 300, (full, isDir, size, level) => {
      isDir ? dirs++ : files++;
      lines.push(`${'  '.repeat(level)}${basename(full)}${isDir ? '/' : `  (${fmtSize(size)})`}`);
    });
    const text = lines.length ? `${r.path}\n${lines.join('\n')}${n >= 300 ? '\n… (stopped at 300 entries)' : ''}` : `${r.path} is empty.`;
    return { ok: true, text, summary: `${files} file${files === 1 ? '' : 's'}, ${dirs} folder${dirs === 1 ? '' : 's'} in ${basename(r.path) || r.path}`, data: { path: r.path, files, dirs } };
  },
};

/** 0.49: how many lines one files.read returns at most (and never more than MAX_READ characters). */
export const READ_LINES = 600;
/** 0.49: after this many reads and searches in a row without a change, a coding run is told to act. */
export const READS_BEFORE_NUDGE = 14;

/**
 * 0.49: what a coding run has read so far. The Qwen 3 Coder 30B bench runs read the same few files
 * 29-39 times and one ran out of time: a file that has not changed since it was read twice is not
 * sent again, and a run that only reads and searches is told to make the change.
 */
export interface ReadLog { seen: Map<string, number>; sinceChange: number; nudges: number }
export const newReadLog = (): ReadLog => ({ seen: new Map(), sinceChange: 0, nudges: 0 });
/** A file was changed (written, edited, moved or deleted): reading it again is the right thing now. */
export const changedFile = (ctx: Pick<ToolCtx, 'reading'>) => { if (ctx.reading) ctx.reading.sinceChange = 0; };

/** A note added to a read or search result when a run has only been reading for a while (null: none). */
function readingNote(ctx: Pick<ToolCtx, 'reading'>): string | null {
  const log = ctx.reading;
  if (!log) return null;
  log.sinceChange++;
  if (log.sinceChange < READS_BEFORE_NUDGE * (log.nudges + 1)) return null;
  log.nudges++;
  return `(Lotus) You have read and searched ${log.sinceChange} times without changing a file. You have seen enough: if the request needs a change, make it now with files.edit or files.write; if it is a question, answer it now.`;
}

/** Lines start-end of a text, numbered like "12| code" (the number is not part of the file). */
export function numberLines(text: string, start = 1, end = Infinity): { text: string; from: number; to: number; total: number; cut: boolean } {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const total = lines.length;
  const from = Math.min(Math.max(1, Math.floor(start) || 1), Math.max(1, total));
  let to = Math.min(total, Number.isFinite(end) ? Math.max(from, Math.floor(end)) : total, from + READ_LINES - 1);
  const width = String(to).length;
  const out: string[] = [];
  let chars = 0, cut = false;
  for (let n = from; n <= to; n++) {
    const body = lines[n - 1] ?? '';
    // 0.49: an empty line is "12|" with nothing after it (models copied "12| " back as a line holding a space).
    const line = `${String(n).padStart(width)}|${body ? ` ${body}` : ''}`;
    if (chars + line.length > MAX_READ && out.length) { to = n - 1; cut = true; break; }
    out.push(line);
    chars += line.length + 1;
  }
  return { text: out.join('\n'), from, to, total, cut };
}

/** "12| code" lines copied from files.read, back to the file's own text (null when they aren't numbered). */
export function unnumber(text: string): string | null {
  const lines = text.split(/\r?\n/);
  const filled = lines.filter((l) => l.trim());
  const rx = /^\s*(\d+)\|(?: |$)/;
  if (!filled.length) return null;
  if (filled.every((l) => rx.test(l))) return lines.map((l) => l.replace(/^\s*\d+\| ?/, '')).join('\n');
  // 0.49f bench: a half-numbered passage (line 1 without its number, the rest with). Take numbers off only
  // when at least two lines have them and they count up with the lines, so code like "1| 2" stays.
  const numbered = lines.map((l, i) => { const m = rx.exec(l); return m ? { i, n: Number(m[1]) } : null; }).filter((x): x is { i: number; n: number } => !!x);
  if (numbered.length < 2 || !numbered.every((x) => x.n - x.i === numbered[0].n - numbered[0].i)) return null;
  return lines.map((l) => (rx.test(l) ? l.replace(/^\s*\d+\| ?/, '') : l)).join('\n');
}

/**
 * 0.49: where a passage of two or more lines is in a text when spaces at the ends of lines are ignored
 * (a blank line copied as " " still matches an empty one). The first line may start part-way into a
 * line (its indentation left out). Only when it is there exactly once. Returns the range to replace.
 */
/** 0.49: lines 2 onwards without one leading space, when every one of them that has text starts with a space (null otherwise). */
export function dedentOne(text: string): string | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const rest = lines.slice(1).filter((l) => l.trim());
  if (!rest.length || !rest.every((l) => l.startsWith(' '))) return null;
  return [lines[0], ...lines.slice(1).map((l) => (l.startsWith(' ') ? l.slice(1) : l))].join('\n');
}

const indentOf = (l: string) => l.length - l.trimStart().length;

/**
 * 0.49: a passage whose every line is indented by the same amount more or less than in the file (seen in
 * the 0.49 bench: a method copied at the top level, a block 2 spaces short). Matches whole lines, ignoring
 * line-end spaces, only where it fits exactly one place; `shift` is how many characters to add (or take
 * off) at the start of each line of the replacement.
 */
export function shiftMatch(text: string, passage: string): { start: number; end: number; shift: number; pad: string; first: { want: number; file: string } | null } | null {
  const want = passage.replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd());
  while (want.length && !want[0]) want.shift();
  while (want.length && !want[want.length - 1]) want.pop();
  if (!want.length) return null;
  // The first line may be indented anyhow (0.49f bench: one extra space on line 1 only); the others set the shift.
  const rest = want.slice(1).filter(Boolean);
  const free = rest.length > 0;
  const base = Math.min(...(free ? rest : want).map(indentOf));
  // Runs of blank lines count as one gap (0.49f bench: one blank line sent where Python had two).
  const flat: string[] = [];
  for (const [j, l] of want.entries()) { const x = j === 0 && free ? l.trimStart() : l.slice(base); if (x || flat[flat.length - 1] !== '') flat.push(x); }
  const lines = text.split('\n');
  const starts: number[] = [];
  let pos = 0;
  for (const l of lines) { starts.push(pos); pos += l.length + 1; }
  const clean = lines.map((l) => l.replace(/\r$/, '').trimEnd());
  /** The file's lines from i that match flat at one indentation: the index of the last one, or -1. */
  const tryAt = (i: number): { last: number; indent: string; first: string } | -1 => {
    let k = i, at = -1, indent = '';
    const first = clean[i].slice(0, indentOf(clean[i]));
    for (const [j, w] of flat.entries()) {
      if (!w) { if (k >= clean.length || clean[k]) return -1; while (k < clean.length && !clean[k]) k++; continue; }
      if (k >= clean.length || !clean[k]) return -1;
      if (j === 0 && free) { if (clean[k].trimStart() !== w) return -1; k++; continue; }
      const ind = indentOf(clean[k]);
      // The indentation the first line sets, plus the passage's own relative indentation.
      if (at < 0) { at = ind - indentOf(w); if (at < 0) return -1; indent = clean[k].slice(0, at); }
      if (clean[k].slice(0, at).trim() || clean[k].slice(at) !== w) return -1;
      k++;
    }
    return { last: k - 1, indent, first };
  };
  let hit: { i: number; last: number; indent: string; first: string } | null = null;
  for (let i = 0; i < clean.length; i++) {
    if (!clean[i]) continue;
    const m = tryAt(i);
    if (m === -1) continue;
    if (hit) return null;
    hit = { i, ...m };
  }
  if (!hit) return null;
  return { start: starts[hit.i], end: starts[hit.last] + clean[hit.last].length, shift: hit.indent.length - base, pad: hit.indent, first: free ? { want: indentOf(want[0]), file: hit.first } : null };
}

/** The replacement moved by `shift` characters of indentation (added from `pad`, or taken off). */
export function reindent(text: string, shift: number, pad: string): string {
  if (!shift) return text;
  const add = shift > 0 ? (pad[0] ?? ' ').repeat(shift) : '';
  return text.replace(/\r\n/g, '\n').split('\n').map((l) => {
    if (!l.trim()) return l;
    if (shift > 0) return add + l;
    const cut = Math.min(-shift, indentOf(l));
    return l.slice(cut);
  }).join('\n');
}

export function looseMatch(text: string, passage: string): { start: number; end: number } | null {
  const want = passage.replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd());
  while (want.length && !want[0]) want.shift();
  while (want.length && !want[want.length - 1]) want.pop();
  if (want.length < 2) return null;
  const lines = text.split('\n');
  const starts: number[] = [];
  let pos = 0;
  for (const l of lines) { starts.push(pos); pos += l.length + 1; }
  const clean = lines.map((l) => l.replace(/\r$/, '').trimEnd());
  let hit = -1;
  for (let i = 0; i + want.length <= clean.length; i++) {
    if (!clean[i].endsWith(want[0])) continue;
    let ok = true;
    for (let j = 1; j < want.length && ok; j++) ok = clean[i + j] === want[j];
    if (!ok) continue;
    if (hit >= 0) return null;
    hit = i;
  }
  if (hit < 0) return null;
  const last = hit + want.length - 1;
  return { start: starts[hit] + clean[hit].length - want[0].length, end: starts[last] + clean[last].length };
}

export const filesRead: Tool = {
  name: 'files.read', label: 'Reading a file', risk: 'read',
  description: 'Read a text file (notes, code, Markdown, CSV, JSON…) in a folder the user allowed. In coding mode every line starts with its number ("12| "), which is not part of the file; read part of a long file with start_line and end_line.',
  parameters: { type: 'object', properties: {
    path: { type: 'string', description: 'File path (absolute, or relative to the first allowed folder).' },
    start_line: { type: 'integer', description: 'First line to read (default 1). Lines come numbered.' },
    end_line: { type: 'integer', description: 'Last line to read (default: up to 600 lines).' },
    offset: { type: 'integer', description: 'Character to start from, for long files (default 0). Prefer start_line.' },
  }, required: ['path'] },
  describe: (a) => `Read ${String(a.path)}${a.start_line || a.end_line ? ` (lines ${Number(a.start_line) || 1}-${a.end_line ? Number(a.end_line) : 'end'})` : ''}`,
  async run(a, ctx) {
    const r = resolveInFolders(ctx.folders, a.path);
    if ('error' in r) return { ok: false, text: r.error, summary: r.error };
    let st; try { st = statSync(r.path); } catch { return { ok: false, text: `${r.path} does not exist. Use files.list or files.search to find the right name.`, summary: 'File not found' }; }
    if (st.isDirectory()) return { ok: false, text: `${r.path} is a folder. Use files.list.`, summary: 'That is a folder' };
    if (st.size > 20 * 1024 * 1024) return { ok: false, text: `${basename(r.path)} is ${fmtSize(st.size)}, too large to read.`, summary: 'File too large' };
    const buf = readFileSync(r.path);
    if (!isText(buf)) return { ok: false, text: `${basename(r.path)} is not a text file. For PDFs, Word, PowerPoint, Excel and EPUB use docs.read (pages) or docs.search.`, summary: 'Not a text file' };
    const all = buf.toString('utf8');
    const byLine = !!ctx.coding || a.start_line !== undefined || a.end_line !== undefined;
    if (!byLine || (a.offset && a.start_line === undefined)) {
      const off = Math.max(0, Number(a.offset) || 0);
      const part = all.slice(off, off + MAX_READ);
      const more = off + MAX_READ < all.length;
      return {
        ok: true,
        text: `${r.path} (${all.length.toLocaleString('en')} characters${off ? `, from ${off}` : ''}):\n${part}${more ? `\n… (more: call files.read with offset ${off + MAX_READ})` : ''}`,
        summary: `${basename(r.path)} · ${fmtSize(st.size)}`, data: { path: r.path },
      };
    }
    const part = numberLines(all, Number(a.start_line) || 1, a.end_line === undefined ? Infinity : Number(a.end_line) || Infinity);
    const range = `${part.from}-${part.to}`;
    const whole = part.from === 1 && part.to >= part.total;
    const summary = `${basename(r.path)} · ${whole ? `${part.total} lines` : `lines ${range} of ${part.total}`}`;
    // 0.49: the same unchanged part of a file, read again and again (coding runs only).
    const log = ctx.reading;
    if (log) {
      const key = `${r.path}|${st.mtimeMs}|${st.size}|${range}`;
      const times = (log.seen.get(key) ?? 0) + 1;
      log.seen.set(key, times);
      // The third time: a short note (the text is in its earlier steps). From the fourth, the text again with a
      // firm next step: the 0.49d bench showed Qwen 3 Coder 30B asking 26 times when it never got it back.
      // From the 6th: a hard stop (0.49e bench: the 30B read a 9-line file 36 times with the text and the note).
      if (times >= 6) {
        const note = readingNote(ctx);
        return { ok: false, text: `Lotus refused to read ${basename(r.path)} lines ${range} again: you have read it ${times - 1} times and it has not changed. Do not call files.read on it again. Make the change now with files.write (the whole new file) or files.edit, or give your answer.${note ? `\n\n${note}` : ''}`, summary: 'Read again too often' };
      }
      if (times === 3) {
        const note = readingNote(ctx);
        return { ok: true, text: `You have already read ${basename(r.path)} lines ${range} ${times - 1} times and it has not changed since: its text is in your earlier steps. Don't read it again. Use what you read: change the file with files.edit, read a different part with start_line and end_line, or answer.${note ? `\n\n${note}` : ''}`, summary: `${summary} (already read)`, data: { path: r.path } };
      }
    }
    const head = all.length === 0 ? `${r.path} is empty (0 lines).`
      : `${r.path} (${whole ? `${part.total} lines` : `lines ${range} of ${part.total}`}; the "N| " at the start of each line is its number, not part of the file):`;
    const more = part.to < part.total ? `\n… (${part.total - part.to} more lines: call files.read with start_line ${part.to + 1})` : '';
    const times = log?.seen.get(`${r.path}|${st.mtimeMs}|${st.size}|${range}`) ?? 0;
    const again = times === 2 ? '\n(Lotus) You had read this already and it has not changed. Work from it now instead of reading it again.'
      : times >= 4 ? `\n(Lotus) You have now read this exact part ${times} times and it has not changed. Its whole text is right above: do not read it again. Your next step must be a change: files.edit (copy the lines from above, without the "N|" numbers) or files.write with the whole new file. If no change is needed, answer now.` : '';
    const note = readingNote(ctx);
    return { ok: true, text: `${head}${all.length ? `\n${part.text}` : ''}${more}${again}${note ? `\n\n${note}` : ''}`, summary, data: { path: r.path } };
  },
};

/** 0.49: a file pattern ("*.ts", "src/**\/*.py", "*.{js,jsx}") as a test on paths relative to the search folder. */
export function globTest(glob: string): (rel: string) => boolean {
  const g = glob.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { i++; if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { const end = g.indexOf('}', i); if (end < 0) { re += '\\{'; continue; } re += `(?:${g.slice(i + 1, end).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`; i = end; }
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  const rx = new RegExp(`^${re}$`, winLike ? 'i' : '');
  // A pattern without a folder ("*.ts") matches the file name anywhere.
  return g.includes('/') ? (rel) => rx.test(rel) : (rel) => rx.test(rel.slice(rel.lastIndexOf('/') + 1));
}

const MAX_HITS = 60;
const HITS_PER_FILE = 6;

export const filesSearch: Tool = {
  name: 'files.search', label: 'Searching files', risk: 'read',
  description: 'Find files by name or by text inside them, in the folders the user allowed. Shows each matching line with its file and line number. regex true searches with a regular expression ("function\\s+add", "class \\w+Error"); glob keeps only matching files ("*.py", "src/**/*.ts"); a glob with no query lists the matching files.',
  parameters: { type: 'object', properties: {
    query: { type: 'string', description: 'Text to look for in file names and contents (a regular expression when regex is true). Case is ignored.' },
    regex: { type: 'boolean', description: 'Treat query as a regular expression (default false).' },
    glob: { type: 'string', description: 'Only files whose path matches this pattern, e.g. "*.js", "src/**/*.py", "*.{ts,tsx}".' },
    path: { type: 'string', description: 'Folder to search in (default: every allowed folder).' },
  } },
  describe: (a) => a.query ? `Search for “${String(a.query)}”${a.glob ? ` in ${String(a.glob)}` : ''}` : `Find files ${String(a.glob ?? '')}`,
  async run(a, ctx) {
    const raw = String(a.query ?? '').trim();
    const glob = String(a.glob ?? '').trim();
    if (!raw && !glob) return { ok: false, text: 'Give some text to search for (query), or a file pattern (glob) such as "*.py".', summary: 'Nothing to search for' };
    let rx: RegExp | null = null;
    if (raw && a.regex === true) {
      try { rx = new RegExp(raw, 'i'); } catch (e) { return { ok: false, text: `That regular expression is not valid (${(e as Error).message}). Fix it, or search for plain text with regex false.`, summary: 'Pattern not valid' }; }
    }
    const q = raw.toLowerCase();
    const findIn = (line: string) => (rx ? rx.test(line) : line.toLowerCase().includes(q));
    const keep = glob ? globTest(glob) : null;
    let roots = ctx.folders;
    if (a.path) { const r = resolveInFolders(ctx.folders, a.path); if ('error' in r) return { ok: false, text: r.error, summary: r.error }; roots = [r.path]; }
    const hits: string[] = [];
    let files = 0, scanned = 0, full = false;
    const started = Date.now();
    // Paths are shown from the search folder ("src/cart.js:12") in coding runs: shorter, and what files.read takes.
    const show = (root: string, p: string) => (ctx.coding ? relative(root, p).split(sep).join('/') : p);
    for (const root of roots) {
      walk(root, 12, 8000, (p, isDir, size) => {
        if (hits.length >= MAX_HITS || Date.now() - started > 8000 || ctx.signal.aborted) { full = hits.length >= MAX_HITS; return false; }
        const rel = relative(root, p).split(sep).join('/');
        const name = basename(p);
        if (isDir) { if (!keep && q && !rx && name.toLowerCase().includes(q)) hits.push(`${show(root, p)}/  (folder name)`); return; }
        if (keep && !keep(rel)) return;
        scanned++;
        if (!raw) { hits.push(`${show(root, p)}  (${fmtSize(size)})`); files++; return; }
        const nameHit = rx ? rx.test(name) : name.toLowerCase().includes(q);
        if (nameHit) { hits.push(`${show(root, p)}  (file name)`); files++; }
        if (size > 1024 * 1024) return;
        try {
          const buf = readFileSync(p);
          if (!isText(buf)) return;
          const lines = buf.toString('utf8').split(/\r?\n/);
          let inFile = 0;
          for (let i = 0; i < lines.length && hits.length < MAX_HITS; i++) {
            if (!findIn(lines[i])) continue;
            if (++inFile > HITS_PER_FILE) { hits.push(`${show(root, p)}  … more matches in this file`); break; }
            const t = lines[i].trim();
            hits.push(`${show(root, p)}:${i + 1}: ${t.length > 200 ? `${t.slice(0, 200)}…` : t}`);
          }
          if (inFile && !nameHit) files++;
        } catch { /* unreadable */ }
      });
    }
    const what = raw ? `“${raw}”${glob ? ` in ${glob}` : ''}` : glob;
    const note = readingNote(ctx);
    const text = hits.length
      ? `${raw ? `${files} file${files === 1 ? '' : 's'} match ${what}` : `${files} file${files === 1 ? '' : 's'} match ${glob}`} (${scanned} files looked at${full ? `; stopped at ${MAX_HITS} results, so narrow the search with glob or path` : ''}):\n${hits.join('\n')}`
      : `No files match ${what} (${scanned} files looked at in ${roots.join(', ')}).${rx || !raw ? '' : ' Try fewer words, or regex true with a pattern.'}`;
    return {
      ok: true,
      text: note ? `${text}\n\n${note}` : text,
      summary: `${hits.length ? files : 0} file${files === 1 ? '' : 's'} for “${(raw || glob).slice(0, 40)}”`,
    };
  },
};

/** files.write's mode: what the model asked for, else "create" (Chat: never replace a file by surprise)
 *  or "overwrite" in coding mode, where rewriting a file you just read is the normal way to change it. */
export const writeMode = (a: Record<string, unknown>, ctx: Pick<ToolCtx, 'coding'>): 'create' | 'overwrite' | 'append' =>
  a.mode === 'create' || a.mode === 'overwrite' || a.mode === 'append' ? a.mode : ctx.coding ? 'overwrite' : 'create';

export const filesWrite: Tool = {
  name: 'files.write', label: 'Saving a file', risk: 'risky',
  description: 'Create or change a text file in a folder the user allowed. mode "create" (default) refuses to replace an existing file; "overwrite" replaces it; "append" adds to the end. In coding mode the default is "overwrite": the whole file is replaced with content.',
  parameters: { type: 'object', properties: {
    path: { type: 'string', description: 'File path (absolute, or relative to the first allowed folder), including the extension, e.g. notes/ideas.md.' },
    content: { type: 'string', description: 'The full text to write.' },
    mode: { type: 'string', description: 'create, overwrite or append.', enum: ['create', 'overwrite', 'append'] },
  }, required: ['path', 'content'] },
  describe: (a) => `${a.mode === 'overwrite' ? 'Replace' : a.mode === 'append' ? 'Add to' : 'Create'} ${String(a.path)} (${String(a.content ?? '').length.toLocaleString('en')} characters)`,
  touches(a, ctx) { const r = resolveInFolders(ctx.folders, a.path, true); return 'error' in r ? [] : [r.path]; },
  destructive(a, ctx) {
    // STATE #9: blanking a file with spaces is deleting its contents, whatever the approval setting.
    if (writeMode(a, ctx) !== 'overwrite' || String(a.content ?? '').trim()) return null;
    const r = resolveInFolders(ctx.folders, a.path, true);
    if ('error' in r || !existsSync(r.path) || statSync(r.path).isDirectory()) return null;
    return statSync(r.path).size > 0 ? `This empties ${basename(r.path)} (its contents would be lost)` : null;
  },
  async run(a, ctx) {
    const r = resolveInFolders(ctx.folders, a.path, true);
    if ('error' in r) return { ok: false, text: r.error, summary: r.error };
    const content = String(a.content ?? '');
    if (content.length > MAX_WRITE) return { ok: false, text: 'That is more than 2 MB of text; write it in parts with mode "append".', summary: 'Too large' };
    const mode = writeMode(a, ctx);
    const exists = existsSync(r.path);
    if (exists && statSync(r.path).isDirectory()) return { ok: false, text: `${r.path} is a folder. Give a file name.`, summary: 'That is a folder' };
    if (exists && mode === 'create') return { ok: false, text: `${r.path} already exists. Use mode "overwrite" to replace it or "append" to add to it, or pick another name.`, summary: 'File already exists' };
    mkdirSync(dirname(r.path), { recursive: true });
    if (mode === 'append') appendFileSync(r.path, content); else writeFileSync(r.path, content);
    changedFile(ctx);
    const size = statSync(r.path).size;
    const verb = mode === 'append' ? 'Added to' : exists ? 'Replaced' : 'Created';
    return { ok: true, text: `${verb} ${r.path} (${fmtSize(size)}).`, summary: `${verb} ${basename(r.path)}`, data: { path: r.path } };
  },
};

/**
 * Changes part of a file: replaces an exact passage (0.9.1). Safer than rewriting a whole file with
 * files.write, which small models get wrong on long files (dropped sections).
 */
export const filesEdit: Tool = {
  name: 'files.edit', label: 'Editing a file', risk: 'risky',
  description: 'Change part of an existing text file: replace an exact passage with new text. Read the file first and copy the passage exactly (spaces and line breaks included). The passage must appear once, unless all is true.',
  parameters: { type: 'object', properties: {
    path: { type: 'string', description: 'File path (absolute, or relative to the first allowed folder).' },
    find: { type: 'string', description: 'The exact text to replace, copied from the file.' },
    replace: { type: 'string', description: 'The new text (empty to delete the passage).' },
    all: { type: 'boolean', description: 'Replace every place it appears (default false).' },
  }, required: ['path', 'find', 'replace'] },
  describe: (a) => `Change ${String(a.path)}: replace “${String(a.find ?? '').replace(/\s+/g, ' ').slice(0, 60)}${String(a.find ?? '').length > 60 ? '…' : ''}”`,
  touches(a, ctx) { const r = resolveInFolders(ctx.folders, a.path, true); return 'error' in r ? [] : [r.path]; },
  destructive(a, ctx) {
    if (String(a.replace ?? '').trim()) return null;
    const r = resolveInFolders(ctx.folders, a.path, true);
    if ('error' in r || !existsSync(r.path) || statSync(r.path).isDirectory()) return null;
    let before = '';
    try { before = readFileSync(r.path, 'utf8'); } catch { return null; }
    const find = String(a.find ?? '');
    if (!find || !before.trim()) return null;
    const after = a.all === true ? before.split(find).join(String(a.replace ?? '')) : before.replace(find, () => String(a.replace ?? ''));
    return after.trim() ? null : `This empties ${basename(r.path)} (its contents would be lost)`;
  },
  async run(a, ctx) {
    const r = resolveInFolders(ctx.folders, a.path, true);
    if ('error' in r) return { ok: false, text: r.error, summary: r.error };
    if (!existsSync(r.path) || statSync(r.path).isDirectory()) return { ok: false, text: `${r.path} isn't a file. Use files.list to find it, or files.write to create it.`, summary: 'No such file' };
    let find = String(a.find ?? ''), repl = String(a.replace ?? '');
    if (!find) return { ok: false, text: 'Give the exact text to replace in "find" (read the file first).', summary: 'Nothing to find' };
    const before = readFileSync(r.path, 'utf8');
    // 0.49: files.read numbers its lines ("12| code"); a passage copied with the numbers still means the text.
    const bare = before.includes(find) ? null : unnumber(find);
    if (bare !== null && bare.trim()) { find = bare; repl = unnumber(repl) ?? repl; }
    // Files saved on Windows use CRLF; let a passage written with \n match it.
    const crlf = !before.includes(find) && before.includes('\r\n') && before.includes(find.replace(/\r?\n/g, '\r\n'));
    const f = crlf ? find.replace(/\r?\n/g, '\r\n') : find, rp = crlf ? repl.replace(/\r?\n/g, '\r\n') : repl;
    const count = before.split(f).length - 1;
    // 0.49: a passage that differs only by spaces at line ends (seen in the 0.49 bench: a blank line copied
    // from files.read as " "), or whose lines after the first carry one extra space at the start (the model
    // dropped "12|" but kept the space after it), still means those lines when they fit exactly one place.
    if (!count) {
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      const shifted = dedentOne(find);
      const tries: [string, string][] = [[find, repl], ...(shifted !== null ? [[shifted, dedentOne(repl) ?? repl] as [string, string]] : [])];
      for (const [tf, tr] of tries) {
        const exact = tf !== find ? before.split(tf.replace(/\r?\n/g, eol)).length - 1 : 0;
        const at = exact === 1 ? { start: before.indexOf(tf.replace(/\r?\n/g, eol)), end: before.indexOf(tf.replace(/\r?\n/g, eol)) + tf.replace(/\r?\n/g, eol).length } : exact > 1 ? null : looseMatch(before, tf);
        if (!at) continue;
        writeFileSync(r.path, before.slice(0, at.start) + tr.replace(/\r?\n/g, eol) + before.slice(at.end));
        changedFile(ctx);
        return { ok: true, text: `Changed 1 place in ${r.path} (${fmtSize(statSync(r.path).size)}).`, summary: `Edited ${basename(r.path)}`, data: { path: r.path } };
      }
      // The whole passage indented more or less than in the file: match it at the file's indentation and
      // move the replacement by the same amount.
      const moved = shiftMatch(before, find);
      if (moved) {
        // Replace from the start of the first line: the replacement is re-indented to fit there.
        const body = repl.replace(/^(?:[ \t]*\r?\n)+/, '');
        let fixed = reindent(body, moved.shift, moved.pad);
        // The first line was matched at whatever indentation it had: the replacement's first line, when it
        // starts like the passage's, takes the file's own indentation instead.
        if (moved.first && indentOf(body) === moved.first.want) fixed = moved.first.file + fixed.trimStart();
        writeFileSync(r.path, before.slice(0, moved.start) + fixed.replace(/\r?\n/g, eol).replace(/\s+$/, '') + before.slice(moved.end));
        changedFile(ctx);
        return { ok: true, text: `Changed 1 place in ${r.path} (${fmtSize(statSync(r.path).size)}). (Your passage was indented differently from the file; Lotus matched it and indented your new text the same way as the file.)`, summary: `Edited ${basename(r.path)}`, data: { path: r.path } };
      }
    }
    if (!count) return { ok: false, text: `That passage isn't in ${basename(r.path)}. Read the file again with files.read and copy the passage exactly.`, summary: 'Passage not found' };
    if (count > 1 && a.all !== true) return { ok: false, text: `That passage appears ${count} times in ${basename(r.path)}. Include more of the surrounding text so it is unique, or set all to true.`, summary: `Passage appears ${count} times` };
    const after = a.all === true ? before.split(f).join(rp) : before.replace(f, () => rp);
    writeFileSync(r.path, after);
    changedFile(ctx);
    const n = a.all === true ? count : 1;
    return { ok: true, text: `Changed ${n} place${n > 1 ? 's' : ''} in ${r.path} (${fmtSize(statSync(r.path).size)}).`, summary: `Edited ${basename(r.path)}`, data: { path: r.path } };
  },
};

/** A path inside the allowed folders that is not one of the folders themselves (never delete or move a whole allowed folder). */
function ownPath(folders: string[], raw: unknown): { path: string } | { error: string } {
  const r = resolveInFolders(folders, raw);
  if ('error' in r) return r;
  if (folders.some((f) => same(real(f), r.path))) return { error: `${r.path} is one of the folders Lotus may use; it can't be deleted or moved as a whole.` };
  return { path: r.path };
}

/** 0.48 (coding mode): delete a file or an empty folder. Lotus keeps a copy first (checkpoints), so Go back brings it back. */
export const filesDelete: Tool = {
  name: 'files.delete', label: 'Deleting a file', risk: 'risky',
  description: 'Delete a file (or an empty folder) in a folder the user allowed, for example an old file after you moved its code elsewhere.',
  parameters: { type: 'object', properties: {
    path: { type: 'string', description: 'File path (absolute, or relative to the first allowed folder).' },
  }, required: ['path'] },
  describe: (a) => `Delete ${String(a.path)}`,
  touches(a, ctx) {
    const r = ownPath(ctx.folders, a.path);
    if ('error' in r || !existsSync(r.path)) return [];
    try { return statSync(r.path).isDirectory() ? [] : [r.path]; } catch { return []; }
  },
  async run(a, ctx) {
    const r = ownPath(ctx.folders, a.path);
    if ('error' in r) return { ok: false, text: r.error, summary: r.error };
    let st; try { st = statSync(r.path); } catch { return { ok: false, text: `${r.path} does not exist, so there is nothing to delete.`, summary: 'No such file' }; }
    if (st.isDirectory()) {
      if (readdirSync(r.path).length) return { ok: false, text: `${r.path} is a folder with files in it. Delete or move the files in it first.`, summary: 'Folder not empty' };
      rmdirSync(r.path);
    } else rmSync(r.path, { force: true });
    changedFile(ctx);
    return { ok: true, text: `Deleted ${r.path}.`, summary: `Deleted ${basename(r.path)}`, data: { path: r.path } };
  },
};

/** 0.48 (coding mode): rename or move a file, inside the allowed folders. Never replaces a file already there. */
export const filesMove: Tool = {
  name: 'files.move', label: 'Renaming a file', risk: 'risky',
  description: 'Rename or move a file in a folder the user allowed (new folders are made as needed). It refuses to replace a file that is already at the new path.',
  parameters: { type: 'object', properties: {
    from: { type: 'string', description: 'The file now (absolute, or relative to the first allowed folder).' },
    to: { type: 'string', description: 'The new path, including the file name.' },
  }, required: ['from', 'to'] },
  describe: (a) => `Rename ${String(a.from)} to ${String(a.to)}`,
  touches(a, ctx) {
    const f = ownPath(ctx.folders, a.from), t = resolveInFolders(ctx.folders, a.to, true);
    return [...('path' in f && existsSync(f.path) && !statSync(f.path).isDirectory() ? [f.path] : []), ...('path' in t ? [t.path] : [])];
  },
  async run(a, ctx) {
    const f = ownPath(ctx.folders, a.from);
    if ('error' in f) return { ok: false, text: f.error, summary: f.error };
    if (!existsSync(f.path)) return { ok: false, text: `${f.path} does not exist. Use files.list to find the right name.`, summary: 'No such file' };
    if (statSync(f.path).isDirectory()) return { ok: false, text: `${f.path} is a folder. Move the files in it one by one.`, summary: 'That is a folder' };
    const t = resolveInFolders(ctx.folders, a.to, true);
    if ('error' in t) return { ok: false, text: t.error, summary: t.error };
    if (same(f.path, t.path)) return { ok: true, text: `${f.path} already has that name.`, summary: 'Nothing to rename' };
    // A change of case only ("app.js" → "App.js") is the same file on Windows and macOS: allowed.
    if (existsSync(t.path) && f.path.toLowerCase() !== t.path.toLowerCase()) return { ok: false, text: `${t.path} already exists. Delete it first with files.delete, or pick another name.`, summary: 'Already exists' };
    mkdirSync(dirname(t.path), { recursive: true });
    renameSync(f.path, t.path);
    changedFile(ctx);
    return { ok: true, text: `Moved ${f.path} to ${t.path}. Update any code that imports or links the old path.`, summary: `Renamed ${basename(f.path)} to ${basename(t.path)}`, data: { path: t.path, from: f.path } };
  },
};

export const FILE_TOOLS = [filesList, filesRead, filesSearch, filesWrite, filesEdit, filesDelete, filesMove];
