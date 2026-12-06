// 0.25: export a chat as Markdown, a Word document, a PDF (through the print dialog) or a tidy page.
// The text is the chat as you see it: the hidden option / install / image blocks are left out, and
// pictures the chat made (or that you attached in this session) are kept.
import type { ChatMessage, ChatSession } from '../types/lotus';
import { visibleMessages } from './rewind';
import { parseImageProposal } from './imageProposal';
import { parseVideoProposal } from './videoProposal';
import { parseInstall } from './install';
import { parseChoices } from './choices';

export type ExportFormat = 'md' | 'docx' | 'pdf' | 'html';
export const EXPORT_FORMATS: { id: ExportFormat; label: string; hint: string }[] = [
  { id: 'md', label: 'Markdown', hint: 'Plain text with formatting, pictures in a folder beside it' },
  { id: 'docx', label: 'Word document', hint: 'Opens in Word, LibreOffice or Google Docs' },
  { id: 'pdf', label: 'PDF', hint: 'Opens the print window: choose “Save as PDF”' },
  { id: 'html', label: 'Copy as a page', hint: 'Paste it into an email, Notion or Google Docs' },
];

/** The reply's visible text (without the machine-readable blocks the cards are made from). */
export function visibleText(m: ChatMessage): string {
  if (m.role === 'user') return m.content;
  const img = parseImageProposal(parseVideoProposal(m.content).text);
  const inst = parseInstall(img.text);
  return parseChoices(inst.text).text;
}

/** Pictures in a message: `studio:` paths (saved in Lotus Studio) or data URLs (attached this session). */
export function messageImages(m: ChatMessage): { name: string; src: string }[] {
  const out: { name: string; src: string }[] = [];
  (m.images ?? []).forEach((b64, i) => out.push({ name: m.files?.filter((f) => f.kind === 'image')[i]?.name ?? `picture-${i + 1}.png`, src: b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}` }));
  for (const t of m.tools ?? []) for (const p of t.media ?? []) if (/\.(png|jpe?g|webp|gif)$/i.test(p)) out.push({ name: p.split(/[\\/]/).pop() ?? p, src: `studio:${p}` });
  return out;
}

export { exportFileName } from './exportName';

export interface ExportOpts { assistant: string; date?: Date }

/** The chat as Markdown. Pictures are `![name](studio:…)` or data URLs; the core swaps them for real files. */
export function chatToMarkdown(s: ChatSession, o: ExportOpts): string {
  const date = (o.date ?? new Date()).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const lines = [`# ${s.title || 'Chat'}`, '', `_Exported from Lotus on ${date}${s.model ? ` · model: ${s.model}` : ''}_`, ''];
  for (const m of visibleMessages(s)) {
    if (m.role === 'system') continue;
    const text = visibleText(m).trim();
    const pics = messageImages(m);
    if (!text && !pics.length) continue;
    lines.push(`## ${m.role === 'user' ? 'You' : o.assistant}`, '');
    for (const p of pics) lines.push(`![${p.name.replace(/[[\]]/g, '')}](${p.src})`, '');
    const files = (m.files ?? []).filter((f) => f.kind === 'text').map((f) => f.name);
    if (files.length) lines.push(`_Attached: ${files.join(', ')}_`, '');
    if (text) lines.push(text, '');
    if (m.sources?.length) lines.push('Sources:', ...m.sources.map((x) => `${x.n}. [${x.title}](${x.url})`), '');
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Small Markdown → HTML for the copied page and the PDF: headings, lists, code, bold, italic, links, tables. */
export function mdToHtml(md: string): string {
  const inline = (t: string) => esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/(^|\W)_([^_]+)_(?=\W|$)/g, '$1<em>$2</em>')
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, a, u) => `<img alt="${a}" src="${u}">`)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
  const out: string[] = [];
  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const ordered = /^\s*\d/.test(l);
      const items: string[] = [];
      for (; i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i]); i++) items.push(`<li>${inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))}</li>`);
      i--; out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`); continue;
    }
    if (/^\|.*\|\s*$/.test(l)) {
      const rows: string[][] = [];
      for (; i < lines.length && /^\|.*\|\s*$/.test(lines[i]); i++) if (!/^\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
      i--; out.push(`<table>${rows.map((r, k) => `<tr>${r.map((c) => (k ? `<td>${inline(c)}</td>` : `<th>${inline(c)}</th>`)).join('')}</tr>`).join('')}</table>`); continue;
    }
    if (/^>\s?/.test(l)) { out.push(`<blockquote>${inline(l.replace(/^>\s?/, ''))}</blockquote>`); continue; }
    if (/^\s*$/.test(l)) continue;
    const para = [l];
    while (i + 1 < lines.length && lines[i + 1].trim() && !/^(#|```|\s*([-*+]|\d+[.)])\s|\||>)/.test(lines[i + 1])) para.push(lines[++i]);
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
  }
  return out.join('\n');
}

/** A self-contained page (copy as a page, and what the PDF prints). `resolve` turns studio: paths into URLs. */
export function chatToHtml(s: ChatSession, o: ExportOpts, resolve: (src: string) => string = (x) => x): string {
  const md = chatToMarkdown(s, o).replace(/\]\((studio:[^)\s]+)\)/g, (_m, p) => `](${resolve(p)})`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(s.title || 'Chat')}</title><style>
body{font:15px/1.55 -apple-system,"Segoe UI",Inter,Arial,sans-serif;color:#1f2937;max-width:720px;margin:32px auto;padding:0 20px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:14px;text-transform:uppercase;letter-spacing:.04em;color:#2563eb;margin:28px 0 6px;border-top:1px solid #e5e7eb;padding-top:14px}
pre{background:#f3f4f6;border-radius:8px;padding:10px 12px;overflow:auto;font:13px/1.45 Consolas,monospace}code{font-family:Consolas,monospace;background:#f3f4f6;border-radius:4px;padding:0 3px}pre code{background:none;padding:0}
img{max-width:100%;border-radius:8px;margin:6px 0}table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #d1d5db;padding:4px 8px;text-align:left}blockquote{border-left:3px solid #2563eb;margin:8px 0;padding-left:10px;color:#6b7280}
@media print{body{margin:0 auto}h2{break-after:avoid}pre,img,table{break-inside:avoid}}
</style></head><body>${mdToHtml(md)}</body></html>`;
}
