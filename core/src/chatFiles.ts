// 0.25: Chat's file jobs in the core.
//   chat_export   a chat as Markdown (pictures copied beside it) or a Word document (pictures inside),
//                 saved in Lotus Studio/Exports/<year-month>/.
//   rules_write   save or create a rules file (AGENTS.md…) in a chat's folder, from the rules editor.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { imageSize, markdownToDocx } from './tools/office';
import { resolveMedia } from './media';
import { isEditableRule } from '../../src/chat/rulesFiles';
import { exportFileName } from '../../src/chat/exportName';

export interface ExportResult { path: string; folder: string; file: string; pictures: number; missing: number }

const MIME_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

/** Bytes of a `studio:` path or a data URL; null when it can't be read. */
function pictureBytes(studio: string, src: string): { bytes: Uint8Array; ext: string } | null {
  if (src.startsWith('studio:')) {
    const full = resolveMedia(studio, src.slice('studio:'.length));
    if (!full || !existsSync(full)) return null;
    return { bytes: new Uint8Array(readFileSync(full)), ext: (/\.(\w+)$/.exec(full)?.[1] ?? 'png').toLowerCase() };
  }
  const m = /^data:(image\/[\w+.-]+);base64,(.+)$/s.exec(src);
  if (!m) return null;
  return { bytes: new Uint8Array(Buffer.from(m[2], 'base64')), ext: MIME_EXT[m[1]] ?? 'png' };
}

/** A name not used yet in `dir`: "Title.md", "Title (2).md"… */
function freeName(dir: string, file: string): string {
  if (!existsSync(join(dir, file))) return file;
  const dot = file.lastIndexOf('.');
  for (let n = 2; ; n++) { const f = `${file.slice(0, dot)} (${n})${file.slice(dot)}`; if (!existsSync(join(dir, f))) return f; }
}

export async function exportChat(studio: string, a: { title: string; format: string; markdown: string }, now = new Date()): Promise<ExportResult> {
  const format = a.format === 'docx' ? 'docx' : 'md';
  if (!a.markdown?.trim()) throw new Error('This chat is empty, so there is nothing to export.');
  const folder = join(studio, 'Exports', `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
  mkdirSync(folder, { recursive: true });
  const file = freeName(folder, exportFileName(a.title, format));
  const path = join(folder, file);
  let pictures = 0, missing = 0;
  const srcs = Array.from(a.markdown.matchAll(/!\[[^\]]*\]\(((?:studio:|data:)[^)\s]+)\)/g)).map((m) => m[1]);
  if (format === 'docx') {
    const images: Record<string, Uint8Array> = {};
    // Word takes PNG, JPEG and GIF; anything else (WebP, a broken file) is left as its name.
    for (const s of srcs) { const p = pictureBytes(studio, s); if (p && imageSize(p.bytes)) { images[s] = p.bytes; pictures++; } else missing++; }
    writeFileSync(path, await markdownToDocx(a.markdown, a.title, images));
  } else {
    // Pictures go in "<name> files/" beside the Markdown, linked by relative paths.
    const picDir = `${file.replace(/\.md$/, '')} files`;
    let md = a.markdown;
    let n = 0;
    for (const s of Array.from(new Set(srcs))) {
      const p = pictureBytes(studio, s);
      if (!p) { missing++; md = md.split(`](${s})`).join('](missing-picture)'); continue; }
      mkdirSync(join(folder, picDir), { recursive: true });
      const name = `picture-${++n}.${p.ext}`;
      writeFileSync(join(folder, picDir, name), p.bytes);
      md = md.split(`](${s})`).join(`](${encodeURI(`${picDir}/${name}`)})`);
      pictures++;
    }
    writeFileSync(path, md, 'utf8');
  }
  return { path, folder, file, pictures, missing };
}

/** Saves a rules file inside `root`. Only the known rules file names, never outside the folder. */
export function writeRules(root: string, rel: string, content: string): { path: string; created: boolean } {
  if (!root || !isAbsolute(root) || !existsSync(root)) throw new Error('That folder is no longer there.');
  const clean = rel.replace(/\\/g, '/');
  if (!isEditableRule(clean) || clean.split('/').some((p) => p === '..' || !p)) throw new Error(`Lotus only edits rules files here (AGENTS.md, CLAUDE.md, .cursorrules…), not ${rel}.`);
  if (content.length > 200_000) throw new Error('That rules file is too long (over 200,000 characters).');
  const base = normalize(root);
  const full = normalize(join(base, ...clean.split('/')));
  if (!full.startsWith(base.endsWith(sep) ? base : base + sep)) throw new Error('That path is outside the folder.');
  const created = !existsSync(full);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
  return { path: full, created };
}
