// 0.25: carries out an export from the Chat page (the formats are described in exportChat.ts).
import type { ChatSession } from '../types/lotus';
import { chatToHtml, chatToMarkdown, type ExportFormat } from './exportChat';
import { loadMedia, rpc } from '../lib/core';
import { copyText } from '../lib/copyText';

export interface ExportDone { text: string; path?: string }

const blobToDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(b); });

/** studio: pictures become data URLs so the copied page and the PDF carry them. */
async function inlinePictures(md: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const m of md.matchAll(/\]\((studio:[^)\s]+)\)/g)) {
    if (out[m[1]]) continue;
    try { out[m[1]] = await blobToDataUrl(await loadMedia(m[1].slice('studio:'.length))); } catch { out[m[1]] = ''; }
  }
  return out;
}

function printHtml(html: string): Promise<void> {
  return new Promise((resolve) => {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
    f.srcdoc = html;
    f.onload = () => {
      setTimeout(() => {
        try { f.contentWindow?.focus(); f.contentWindow?.print(); } finally { setTimeout(() => { f.remove(); resolve(); }, 1000); }
      }, 250);
    };
    document.body.appendChild(f);
  });
}

export async function runExport(s: ChatSession, format: ExportFormat, assistant: string): Promise<ExportDone> {
  const md = chatToMarkdown(s, { assistant });
  if (format === 'md' || format === 'docx') {
    const r = await rpc<{ path: string; file: string; pictures: number; missing: number }>('chat_export', { title: s.title, format, markdown: md });
    const pics = r.pictures ? ` with ${r.pictures} picture${r.pictures === 1 ? '' : 's'}` : '';
    const miss = r.missing ? ` ${r.missing} picture${r.missing === 1 ? ' was' : 's were'} no longer on this computer.` : '';
    return { text: `Saved “${r.file}”${pics} in Lotus Studio › Exports.${miss}`, path: r.path };
  }
  const pics = await inlinePictures(md);
  const html = chatToHtml(s, { assistant }, (src) => pics[src] || src);
  if (format === 'pdf') {
    await printHtml(html);
    return { text: 'In the print window, choose “Save as PDF” (or “Microsoft Print to PDF”) as the printer.' };
  }
  try {
    const body = /<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? html;
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([body], { type: 'text/html' }), 'text/plain': new Blob([md], { type: 'text/plain' }) })]);
    return { text: 'Copied as a page. Paste it into an email, Notion, Word or Google Docs.' };
  } catch {
    if (await copyText(md)) return { text: 'Copied as Markdown (this window couldn’t copy a formatted page).' };
    throw new Error('Couldn’t copy. Try Export › Markdown instead.');
  }
}
