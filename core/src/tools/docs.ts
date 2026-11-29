// 0.33 docs.search / docs.read: chat with documents. Search inside PDFs, Word, PowerPoint, Excel,
// OpenDocument, EPUB, RTF, HTML and text files in the folders the user allowed (a whole folder at once),
// and read given pages. Answers name the file and page, so the model can cite "report.pdf, page 12".
// The text of each file is kept in memory while it hasn't changed (path + size + time), so asking a
// second question about a 300-page PDF doesn't read it again.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import type { Tool, ToolCtx } from '../agent/types';
import { docKind, textFromDocument } from '../../../src/lib/docParse';
import { pageList, pagesOf, passagesOf, searchPassages, type DocPage } from '../../../src/lib/docSearch';
import { resolveInFolders, SKIP_DIRS } from './files';

// pdf.js looks for its worker here before trying to load a file next to itself, which a compiled
// lotusd doesn't have. Loaded the first time a PDF is read.
let worker: Promise<void> | null = null;
const pdfWorker = () => (worker ??= import('pdfjs-dist/legacy/build/pdf.worker.mjs').then((w) => { (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = w; }));

const MAX_FILE = 80 * 1024 * 1024;
const MAX_FILES = 400;
const cache = new Map<string, { key: string; pages: DocPage[] }>();

/** The pages of one document (cached until the file changes). Throws a plain message when unreadable. */
export async function documentPages(path: string): Promise<DocPage[]> {
  const st = statSync(path);
  if (st.size > MAX_FILE) throw new Error(`${basename(path)} is too large (over 80 MB).`);
  const key = `${st.size}:${st.mtimeMs}`;
  const hit = cache.get(path);
  if (hit?.key === key) return hit.pages;
  const name = basename(path);
  const kind = docKind(name);
  if (!kind) throw new Error(`${name} is not a document Lotus can read.`);
  if (kind === 'pdf') await pdfWorker();
  const buf = readFileSync(path);
  const text = await textFromDocument(name, '', { text: async () => buf.toString('utf8'), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer });
  const pages = pagesOf(text ?? '', kind);
  cache.set(path, { key, pages });
  if (cache.size > 60) cache.delete(cache.keys().next().value!);
  return pages;
}

/** Documents in a folder (a few levels down, skipping build and system folders). */
export function documentsIn(root: string, max = MAX_FILES): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 6 || out.length >= max) return;
    let list: import('node:fs').Dirent[] = [];
    try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (out.length >= max) return;
      if (e.name.startsWith('.')) continue;
      const full = join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name.toLowerCase())) walk(full, depth + 1); continue; }
      if (e.isFile() && docKind(e.name) && !/\.(json|xml|ya?ml|log|csv|tsv)$/i.test(e.name)) out.push(full);
    }
  };
  walk(root, 0);
  return out;
}

export const docsSearch: Tool = {
  name: 'docs.search', label: 'Searching documents', risk: 'read',
  description: 'Search inside documents (PDF, Word, PowerPoint, Excel, EPUB, text…) in a folder or one file, even very long ones. Returns the best passages with file name and page number. Use it to answer questions about the user\'s documents, then cite "file, page N". Read more around a hit with docs.read.',
  parameters: { type: 'object', properties: {
    query: { type: 'string', description: 'What to look for: the key words of the question.' },
    path: { type: 'string', description: 'A document or a folder (default: every allowed folder).' },
  }, required: ['query'] },
  describe: (a) => `Search documents for “${String(a.query)}”`,
  async run(a, ctx) {
    const q = String(a.query ?? '').trim();
    if (!q) return { ok: false, text: 'Give some words to search for.', summary: 'Nothing to search for' };
    let files: string[] = [];
    let base = ctx.folders[0] ?? '';
    if (a.path) {
      const r = resolveInFolders(ctx.folders, a.path);
      if ('error' in r) return { ok: false, text: r.error, summary: 'Folder not allowed' };
      let isDir = false;
      try { isDir = statSync(r.path).isDirectory(); } catch { return { ok: false, text: `${r.path} does not exist.`, summary: 'Not found' }; }
      files = isDir ? documentsIn(r.path) : [r.path];
      base = isDir ? r.path : join(r.path, '..');
    } else for (const f of ctx.folders) files.push(...documentsIn(f, MAX_FILES - files.length));
    if (!files.length) return { ok: true, text: 'There are no documents there (PDF, Word, PowerPoint, Excel, EPUB, text).', summary: 'No documents found', data: { empty: true } };
    const passages = [];
    const failed: string[] = [];
    const t0 = Date.now();
    let read = 0;
    for (const f of files) {
      if (ctx.signal.aborted) break;
      if (Date.now() - t0 > 90_000) break;
      ctx.progress(`Reading ${basename(f)} (${++read} of ${files.length})`);
      try { passages.push(...passagesOf(relative(base, f) || basename(f), await documentPages(f))); } catch (e) { failed.push(`${basename(f)}: ${(e as Error).message}`); }
    }
    const hits = searchPassages(passages, q, 8);
    const lines = hits.map((h, i) => `[${i + 1}] ${h.file}, ${h.label}\n${h.text.length > 900 ? `${h.text.slice(0, 900)}…` : h.text}`);
    const note = read < files.length ? `\n(Stopped after ${read} of ${files.length} documents: it took too long. Search one folder or file for the rest.)` : '';
    return {
      ok: true,
      text: hits.length ? `${hits.length} passages from ${new Set(hits.map((h) => h.file)).size} document(s) (${read} searched). Cite them as "file, page".\n\n${lines.join('\n\n')}${note}${failed.length ? `\nCouldn't read: ${failed.slice(0, 5).join('; ')}` : ''}` : `Nothing about “${q}” in ${read} document(s).${note}${failed.length ? ` Couldn't read: ${failed.slice(0, 5).join('; ')}` : ''}`,
      summary: hits.length ? `${hits.length} passage${hits.length === 1 ? '' : 's'} · ${hits.slice(0, 3).map((h) => `${basename(h.file)} ${h.label.replace(/^page /, 'p. ')}`).join(', ')}` : `Nothing found in ${read} document${read === 1 ? '' : 's'}`,
      data: { hits: hits.map((h) => ({ file: h.file, label: h.label, snippet: h.snippet })), ...(hits.length ? {} : { empty: true }) },
    };
  },
};

export const docsRead: Tool = {
  name: 'docs.read', label: 'Reading a document', risk: 'read',
  description: 'Read pages of a document (PDF, Word, PowerPoint, Excel, EPUB, text). Give pages like "12" or "12-14"; leave empty for the start and the number of pages.',
  parameters: { type: 'object', properties: {
    path: { type: 'string', description: 'The document.' },
    pages: { type: 'string', description: 'Pages, slides or parts to read: "3", "3-5", "1, 7".' },
  }, required: ['path'] },
  describe: (a) => `Read ${basename(String(a.path ?? ''))}${a.pages ? `, page ${String(a.pages)}` : ''}`,
  async run(a, ctx: ToolCtx) {
    const r = resolveInFolders(ctx.folders, a.path);
    if ('error' in r) return { ok: false, text: r.error, summary: 'File not allowed' };
    let pages: DocPage[];
    try { pages = await documentPages(r.path); } catch (e) { return { ok: false, text: (e as Error).message, summary: (e as Error).message.slice(0, 80) }; }
    if (!pages.length) return { ok: false, text: `${basename(r.path)} has no text Lotus can read (a scanned PDF needs text recognition first).`, summary: 'No text in it' };
    const want = pageList(String(a.pages ?? ''));
    const chosen = want.length ? pages.filter((p) => want.includes(p.n)) : pages.slice(0, 3);
    if (!chosen.length) return { ok: false, text: `${basename(r.path)} has ${pages.length} ${pages[0].label.split(' ')[0]}s (${pages[0].n} to ${pages[pages.length - 1].n}).`, summary: 'No such page' };
    let out = '', left = 15_000;
    for (const p of chosen) { const t = `--- ${p.label} ---\n${p.text}`; out += `${t.slice(0, left)}\n\n`; left -= t.length; if (left <= 0) break; }
    const kind = pages[0].label.split(' ')[0];
    return { ok: true, text: `${basename(r.path)} (${pages.length} ${kind}s):\n\n${out.trim()}${left <= 0 ? '\n…(cut: ask for fewer pages)' : ''}`, summary: `${basename(r.path)} · ${chosen.length === 1 ? chosen[0].label : `${chosen[0].label} to ${chosen[chosen.length - 1].n}`}`, data: { path: r.path, pages: pages.length } };
  },
};

export const DOC_TOOLS = [docsSearch, docsRead];
