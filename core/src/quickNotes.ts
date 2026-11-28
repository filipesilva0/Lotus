// 0.26: quick thoughts from the island can go to a notes file (beside memory and the task board).
// The file is plain Markdown in "Lotus Studio/Notes", one heading per day, newest day last, so it opens
// in any editor and syncs with any folder sync.
//
//   rpc notes_append { text, file? } → { path }   (file: a name like "Ideas"; default "Quick notes")

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const NOTES_DIR = 'Notes';
export const DEFAULT_NOTES = 'Quick notes';

/** A safe file name for the notes file: no folders or characters Windows refuses; always ".md". */
export function notesFileName(raw: string | undefined): string {
  const n = String(raw ?? '').replace(/\.(md|txt)$/i, '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, '').trim().replace(/^\.+/, '').slice(0, 80);
  return `${n || DEFAULT_NOTES}.md`;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** "## 2026-11-28" for the day of `at` (local time). */
export const dayHeading = (at: number) => { const d = new Date(at); return `## ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/** One note: "- 17:40 · Call the dentist". Several lines stay together, indented under the first. */
export function noteEntry(text: string, at: number): string {
  const d = new Date(at);
  const lines = text.trim().replace(/\r\n/g, '\n').split('\n');
  return `- ${pad(d.getHours())}:${pad(d.getMinutes())} · ${lines[0]}${lines.slice(1).map((l) => `\n  ${l}`).join('')}\n`;
}

/** What to append: the day's heading first when the file doesn't have it yet. */
export function noteAppendText(existing: string, text: string, at: number): string {
  const head = dayHeading(at);
  const hasDay = existing.split('\n').some((l) => l.trim() === head);
  const start = existing && !existing.endsWith('\n') ? '\n' : '';
  return hasDay ? `${start}${noteEntry(text, at)}` : `${start}${existing ? '\n' : ''}${head}\n\n${noteEntry(text, at)}`;
}

export function appendNote(studio: string, text: string, file?: string, at = Date.now()): { path: string } {
  const t = String(text ?? '').trim();
  if (!t) throw new Error('Write something first.');
  const dir = join(studio, NOTES_DIR);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, notesFileName(file));
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
  appendFileSync(path, (existing ? '' : `# ${notesFileName(file).slice(0, -3)}\n\n`) + noteAppendText(existing, t.slice(0, 20_000), at));
  return { path };
}
