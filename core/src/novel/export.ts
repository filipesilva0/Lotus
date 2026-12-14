// 0.51 Novel mode: the finished book as files people read: Markdown, plain text, Word (.docx), EPUB
// (e-readers and phones) and PDF (print). Built here with no outside service. The PDF uses the
// standard Times font, so letters outside Western European languages are left out there (Word and
// EPUB keep every letter).

import { strToU8, zipSync } from 'fflate';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { markdownToDocx } from '../tools/office';
import { saveArtifact, saveTitle } from '../tools/work';
import { Book, slug, wordCount } from './book';

export type ExportFormat = 'md' | 'txt' | 'docx' | 'epub' | 'pdf';
export const EXPORT_FORMATS: ExportFormat[] = ['docx', 'epub', 'pdf', 'md', 'txt'];

export interface BookText { title: string; author: string; chapters: { n: number; title: string; paragraphs: string[][] }[] }

/** Paragraphs of a scene: blank lines split them (single line breaks too, when a model wrote no blank lines). */
export function paragraphs(scene: string): string[] {
  const t = scene.replace(/\r\n/g, '\n').trim();
  const blocks = /\n\s*\n/.test(t) ? t.split(/\n\s*\n/) : t.split('\n');
  return blocks.map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
}

/** The written book: chapters in order, each a list of scenes, each a list of paragraphs. */
export function bookText(book: Book, author = ''): BookText {
  const info = book.info();
  const chapters = book.outline().chapters.map((ch) => ({
    n: ch.n, title: ch.title,
    paragraphs: ch.scenes.map((s) => book.scene(ch.n, s.n)).filter((t): t is string => !!t?.trim()).map(paragraphs),
  })).filter((c) => c.paragraphs.length);
  return { title: info?.title ?? 'Untitled', author, chapters };
}

export function toMarkdown(b: BookText): string {
  return [`# ${b.title}`, b.author ? `\n*${b.author}*` : '', ...b.chapters.map((c) => `\n## Chapter ${c.n}: ${c.title}\n\n${c.paragraphs.map((ps) => ps.join('\n\n')).join('\n\n* * *\n\n')}`)].join('\n').trim() + '\n';
}

export function toText(b: BookText): string {
  return [b.title.toUpperCase(), b.author, '', ...b.chapters.map((c) => `\n\nCHAPTER ${c.n}\n${c.title}\n\n${c.paragraphs.map((ps) => ps.join('\n\n')).join('\n\n*\n\n')}`)].join('\n').trim() + '\n';
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Simple emphasis (*word*, _word_) as italics in EPUB. */
const inline = (s: string) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])[*_]([^*_]+)[*_](?=[\s.,;:!?)]|$)/g, '$1<i>$2</i>');

export function toEpub(b: BookText, id = `urn:uuid:${crypto.randomUUID()}`): Uint8Array {
  const page = (title: string, body: string) => `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><meta charset="utf-8"/><title>${esc(title)}</title><link rel="stylesheet" href="style.css"/></head><body>${body}</body></html>`;
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  files.mimetype = [strToU8('application/epub+zip'), { level: 0 }];
  files['META-INF/container.xml'] = strToU8('<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  files['OEBPS/style.css'] = strToU8('body{font-family:serif;line-height:1.5;margin:0 1em}h1{text-align:center;margin-top:30%}h2{text-align:center;margin:2em 0 1.5em}p{text-indent:1.5em;margin:0}h2+p,.brk+p{text-indent:0}.brk{text-align:center;margin:1em 0}.by{text-align:center;font-style:italic}');
  files['OEBPS/title.xhtml'] = strToU8(page(b.title, `<h1>${esc(b.title)}</h1>${b.author ? `<p class="by">${esc(b.author)}</p>` : ''}`));
  for (const c of b.chapters) {
    const body = `<h2>Chapter ${c.n}<br/>${esc(c.title)}</h2>${c.paragraphs.map((ps) => ps.map((p) => `<p>${inline(p)}</p>`).join('')).join('<p class="brk">* * *</p>')}`;
    files[`OEBPS/ch${c.n}.xhtml`] = strToU8(page(`Chapter ${c.n}`, body));
  }
  const nav = `<nav epub:type="toc" id="toc"><h2>Contents</h2><ol>${b.chapters.map((c) => `<li><a href="ch${c.n}.xhtml">Chapter ${c.n}: ${esc(c.title)}</a></li>`).join('')}</ol></nav>`;
  files['OEBPS/nav.xhtml'] = strToU8(page('Contents', nav));
  files['OEBPS/toc.ncx'] = strToU8(`<?xml version="1.0" encoding="utf-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${esc(id)}"/></head><docTitle><text>${esc(b.title)}</text></docTitle><navMap>${b.chapters.map((c, i) => `<navPoint id="n${c.n}" playOrder="${i + 1}"><navLabel><text>Chapter ${c.n}: ${esc(c.title)}</text></navLabel><content src="ch${c.n}.xhtml"/></navPoint>`).join('')}</navMap></ncx>`);
  const items = [`<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`, `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`, `<item id="css" href="style.css" media-type="text/css"/>`, `<item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>`, ...b.chapters.map((c) => `<item id="ch${c.n}" href="ch${c.n}.xhtml" media-type="application/xhtml+xml"/>`)];
  const spine = [`<itemref idref="title"/>`, `<itemref idref="nav"/>`, ...b.chapters.map((c) => `<itemref idref="ch${c.n}"/>`)];
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  files['OEBPS/content.opf'] = strToU8(`<?xml version="1.0" encoding="utf-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">${esc(id)}</dc:identifier><dc:title>${esc(b.title)}</dc:title>${b.author ? `<dc:creator>${esc(b.author)}</dc:creator>` : ''}<dc:language>en</dc:language><meta property="dcterms:modified">${modified}</meta></metadata><manifest>${items.join('')}</manifest><spine toc="ncx">${spine.join('')}</spine></package>`);
  return zipSync(files as Parameters<typeof zipSync>[0]);
}

// ── PDF (standard Times font, WinAnsi letters) ─────────────────────────────

/** Times-Roman widths (1/1000 em) for characters 32-126. */
const TIMES = [250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564, 444, 921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333, 469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200, 480, 541];
const WIN: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99, 'œ': 0x9c, 'Œ': 0x8c, 'š': 0x9a, 'Š': 0x8a, 'ž': 0x9e, 'Ž': 0x8e, 'Ÿ': 0x9f };

/** A character's WinAnsi byte, or '?' (63) when the standard font has no such letter. */
function winByte(ch: string): number {
  const c = ch.codePointAt(0)!;
  if (c >= 32 && c <= 126) return c;
  if (WIN[ch] !== undefined) return WIN[ch];
  if (c >= 160 && c <= 255) return c;
  return 63;
}
const widthOf = (s: string, size: number) => [...s].reduce((w, ch) => { const b = winByte(ch); return w + (b >= 32 && b <= 126 ? TIMES[b - 32] : 500); }, 0) * size / 1000;
const pdfStr = (s: string) => `(${[...s].map((ch) => { const b = winByte(ch); return b === 40 || b === 41 || b === 92 ? `\\${String.fromCharCode(b)}` : b > 126 ? `\\${b.toString(8).padStart(3, '0')}` : String.fromCharCode(b); }).join('')})`;

/** Splits text into lines no wider than `width` points. */
export function wrap(text: string, size: number, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (widthOf(next, size) <= width || !line) line = next;
    else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  return out;
}

export function toPdf(b: BookText): Uint8Array {
  const W = 432, H = 648, M = 54, SIZE = 11, LEAD = 15.5, INDENT = 16; // 6 x 9 in, a common novel size
  const pages: string[][] = [];
  let ops: string[] = [];
  let y = 0;
  const newPage = () => { ops = []; pages.push(ops); y = H - M; };
  const text = (s: string, x: number, yy: number, size = SIZE) => ops.push(`BT /F1 ${size} Tf ${x.toFixed(1)} ${yy.toFixed(1)} Td ${pdfStr(s)} Tj ET`);
  const center = (s: string, yy: number, size: number) => text(s, (W - widthOf(s, size)) / 2, yy, size);
  newPage();
  center(b.title, H * 0.6, 24);
  if (b.author) center(b.author, H * 0.6 - 36, 13);
  for (const c of b.chapters) {
    newPage();
    y = H - M - 60;
    center(`Chapter ${c.n}`, y, 13); y -= 24;
    for (const l of wrap(c.title, 17, W - 2 * M)) { center(l, y, 17); y -= 24; }
    y -= 20;
    c.paragraphs.forEach((ps, si) => {
      if (si > 0) { if (y < M + LEAD * 2) newPage(); center('*  *  *', y, SIZE); y -= LEAD * 1.6; }
      ps.forEach((p, pi) => {
        const first = pi === 0;
        const lines = wrap(p.replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g, '$1'), SIZE, W - 2 * M - (first ? 0 : INDENT));
        lines.forEach((l, li) => {
          if (y < M) newPage();
          text(l, M + (li === 0 && !first ? INDENT : 0), y);
          y -= LEAD;
        });
      });
    });
  }
  // Objects: catalog, pages, font, then a page and its content stream for each page.
  const objs: string[] = [];
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>');
  pages.forEach((p, i) => {
    const num = i > 0 ? `BT /F1 9 Tf ${(W / 2 - widthOf(String(i + 1), 9) / 2).toFixed(1)} ${(M / 2).toFixed(1)} Td (${i + 1}) Tj ET` : '';
    const stream = [...p, num].filter(Boolean).join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Every character here is one byte (latin1), so string length = byte offset.
  return Uint8Array.from(out, (ch) => ch.charCodeAt(0) & 0xff);
}

/** Writes the book into the work folder as a file the user can open (an artifact card). */
export async function exportBook(book: Book, workDir: string, format: ExportFormat, author = ''): Promise<{ file: string; title: string; kind: string; path: string; words: number; chapters: number }> {
  const b = bookText(book, author);
  if (!b.chapters.length) throw new Error('Nothing is written yet, so there is nothing to export.');
  const name = slug(b.title);
  const title = `${b.title} (${format.toUpperCase()})`;
  const words = b.chapters.reduce((n, c) => n + c.paragraphs.flat().reduce((m, p) => m + wordCount(p), 0), 0);
  if (format === 'md' || format === 'txt' || format === 'docx') {
    const file = `${name}.${format}`;
    const r = await saveArtifact(workDir, file, format === 'txt' ? toText(b) : toMarkdown(b), title);
    return { file, title: r.title, kind: r.kind, path: r.path, words, chapters: b.chapters.length };
  }
  const file = `${name}.${format}`;
  const bin = format === 'epub' ? toEpub(b) : toPdf(b);
  mkdirSync(workDir, { recursive: true });
  const path = join(workDir, file);
  writeFileSync(path, bin);
  return { file, title: saveTitle(workDir, file, title), kind: format === 'epub' ? 'ebook' : 'pdf', path, words, chapters: b.chapters.length };
}

/** Kept for docx previews made outside saveArtifact (tests). */
export const docxOf = (b: BookText) => markdownToDocx(toMarkdown(b), b.title);
