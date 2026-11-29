// 0.33 "Chat with documents": search inside big documents with page numbers. Shared by the window
// (mounted files: the parts that fit a question go to the model) and the core (docs.search / docs.read
// over whole folders). Pure: no files, no React. Tested in core/test/v033-agents.test.ts.
//
// Pages come from the markers docParse.ts writes ("## Page 3" for PDFs, "## Slide 2" for PowerPoint,
// "## Sheet name" for Excel); other documents are cut into numbered parts.

export interface DocPage { /** "page 3", "slide 2", "sheet Budget", "part 4" */ label: string; n: number; text: string }
export interface Passage { file: string; label: string; n: number; text: string }
export interface DocHit extends Passage { score: number; snippet: string }

const MARK = /^## (Page|Slide) (\d+)\s*$/;
const SHEET = /^## (.+)$/;

/** A document's text as pages (or slides, sheets, parts of about 3,000 characters). */
export function pagesOf(text: string, kind: 'pdf' | 'pptx' | 'xlsx' | string = ''): DocPage[] {
  const lines = String(text ?? '').split('\n');
  const out: DocPage[] = [];
  let cur: DocPage | null = null;
  const marked = lines.some((l) => MARK.test(l)) || (kind === 'xlsx' && lines.some((l) => SHEET.test(l)));
  if (marked) {
    for (const l of lines) {
      const m = MARK.exec(l);
      const sh = !m && kind === 'xlsx' ? SHEET.exec(l) : null;
      if (m || sh) {
        if (cur) out.push(cur);
        cur = m ? { label: `${m[1].toLowerCase()} ${m[2]}`, n: Number(m[2]), text: '' } : { label: `sheet ${sh![1].trim()}`, n: out.length + 1, text: '' };
        continue;
      }
      if (cur) cur.text += (cur.text ? '\n' : '') + l;
    }
    if (cur) out.push(cur);
    return out.filter((p) => p.text.trim());
  }
  // No pages: parts of about 3,000 characters, cut at paragraph breaks.
  let buf = '', n = 0;
  for (const para of String(text ?? '').split(/\n{2,}/)) {
    if (buf && buf.length + para.length > 3000) { out.push({ label: `part ${++n}`, n, text: buf }); buf = ''; }
    buf += (buf ? '\n\n' : '') + para;
  }
  if (buf.trim()) out.push({ label: `part ${++n}`, n, text: buf });
  return out;
}

/** Pages cut into passages of about `size` characters (a long page gives several, all with its number). */
export function passagesOf(file: string, pages: DocPage[], size = 900): Passage[] {
  const out: Passage[] = [];
  for (const p of pages) {
    const t = p.text.trim();
    if (t.length <= size * 1.4) { out.push({ file, label: p.label, n: p.n, text: t }); continue; }
    let i = 0;
    while (i < t.length) {
      let end = Math.min(t.length, i + size);
      if (end < t.length) { const br = t.lastIndexOf('\n', end); const dot = t.lastIndexOf('. ', end); const cut = Math.max(br, dot); if (cut > i + size * 0.5) end = cut + 1; }
      out.push({ file, label: p.label, n: p.n, text: t.slice(i, end).trim() });
      i = end;
    }
  }
  return out;
}

const STOP = new Set('the and for are but not you your with this that was what how can could would should have has had from they them then than there here about into just like please want need make does did its our out who why when where which will all any some one get got use using is it to of in on a an be do so if or as at by we i me my de da do das dos que em um uma para com por os as e o a no na'.split(' '));

/** Search words: lowercase, accents kept, filler left out. */
export function terms(q: string): string[] {
  const out: string[] = [];
  for (const raw of String(q ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 2 || STOP.has(raw) || out.includes(raw)) continue;
    out.push(raw);
    if (out.length >= 16) break;
  }
  return out;
}

const tokens = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * The passages that best answer `query` (BM25: rare words count more, long passages don't win by
 * size), with a short snippet around the first match. A passage that holds the whole phrase gets a bonus.
 */
export function searchPassages(passages: Passage[], query: string, limit = 8): DocHit[] {
  const qs = terms(query);
  if (!qs.length || !passages.length) return [];
  const toks = passages.map((p) => tokens(p.text));
  const avg = toks.reduce((a, t) => a + t.length, 0) / toks.length || 1;
  const df = new Map<string, number>();
  for (const q of qs) df.set(q, toks.filter((t) => t.some((w) => w.startsWith(q))).length);
  const N = passages.length, k1 = 1.2, b = 0.75;
  const phrase = String(query).toLowerCase().replace(/\s+/g, ' ').trim();
  const hits: DocHit[] = [];
  passages.forEach((p, i) => {
    let score = 0;
    for (const q of qs) {
      const tf = toks[i].filter((w) => w === q || (q.length >= 4 && w.startsWith(q))).length;
      if (!tf) continue;
      const idf = Math.log(1 + (N - df.get(q)! + 0.5) / (df.get(q)! + 0.5));
      score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * toks[i].length) / avg)));
    }
    if (!score) return;
    if (phrase.length > 6 && p.text.toLowerCase().replace(/\s+/g, ' ').includes(phrase)) score *= 1.5;
    hits.push({ ...p, score, snippet: snippet(p.text, qs) });
  });
  return hits.sort((a, b) => b.score - a.score || a.n - b.n).slice(0, limit);
}

/** About 240 characters around the first search word. */
export function snippet(text: string, qs: string[], width = 240): string {
  const low = text.toLowerCase();
  const at = Math.min(...qs.map((q) => { const i = low.indexOf(q); return i < 0 ? Infinity : i; }));
  const start = Number.isFinite(at) ? Math.max(0, at - Math.floor(width / 3)) : 0;
  const s = text.slice(start, start + width).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${s}${start + width < text.length ? '…' : ''}`;
}

/** "3", "3-5", "3, 7, 9-10", "slide 2" → page numbers (at most 40). */
export function pageList(spec: string): number[] {
  const out: number[] = [];
  for (const part of String(spec ?? '').split(/[,;]/)) {
    const m = /(\d+)\s*(?:-|–|to)\s*(\d+)/.exec(part) ?? /(\d+)/.exec(part);
    if (!m) continue;
    const a = Number(m[1]), z = Number(m[2] ?? m[1]);
    for (let n = Math.min(a, z); n <= Math.max(a, z) && out.length < 40; n++) if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** "report.pdf, page 12" */
export const where = (p: Pick<Passage, 'file' | 'label'>) => `${p.file}, ${p.label}`;
