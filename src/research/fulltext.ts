// 0.37: reading the whole paper, not only its abstract, when it is free to read.
// PubMed Central's open papers come as clean XML from Europe PMC; most arXiv papers have an HTML
// version. Lotus keeps the parts that carry the evidence (methods, results, discussion, conclusions)
// so a small local model reads the numbers instead of the introduction.

import { get } from './repos';
import type { Source } from './types';

/** Sections worth reading, in the order they are kept when space runs out. */
const WANT: [RegExp, string][] = [
  [/^(results?|findings|outcomes?|experiments?|evaluation|experimental results)\b/i, 'Results'],
  [/^(conclusions?|concluding remarks|summary)\b/i, 'Conclusions'],
  [/^(discussion|general discussion)\b/i, 'Discussion'],
  [/^(limitations?|strengths and limitations|threats to validity)\b/i, 'Limitations'],
  [/^(methods?|materials and methods|methodology|study design|participants|setup)\b/i, 'Methods'],
];

const strip = (s: string) => s
  .replace(/<(script|style|math|table-wrap-foot|ref-list|fig|figure|svg)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<xref[^>]*>[\s\S]*?<\/xref>/gi, '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();

export interface Section { title: string; text: string }

/** JATS XML (PubMed Central / Europe PMC): each top-level <sec> with its <title>. */
export function sectionsFromJats(xml: string): Section[] {
  const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(xml)?.[1] ?? '';
  const out: Section[] = [];
  // Top-level sections only: walk the body, counting nesting.
  const re = /<sec\b[^>]*>|<\/sec>/gi;
  let depth = 0, start = -1, m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m[0].startsWith('</')) { depth--; if (depth === 0 && start >= 0) { const inner = body.slice(start, m.index); const title = strip(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(inner)?.[1] ?? ''); out.push({ title, text: strip(inner.replace(/<title[^>]*>[\s\S]*?<\/title>/i, '')) }); start = -1; } }
    else { if (depth === 0) start = m.index + m[0].length; depth++; }
  }
  return out;
}

/** arXiv's HTML papers (LaTeXML): sections start at <h2 class="ltx_title ltx_title_section">. */
export function sectionsFromArxivHtml(html: string): Section[] {
  const parts = html.split(/<h2[^>]*class="[^"]*ltx_title_section[^"]*"[^>]*>/i).slice(1);
  return parts.map((p) => {
    const end = p.indexOf('</h2>');
    const title = strip(p.slice(0, end)).replace(/^[\dIVX]+\.?\s*/, '');
    return { title, text: strip(p.slice(end + 5)) };
  });
}

/** The evidence-bearing parts, up to `max` characters: results first, then conclusions, discussion, limits, methods. */
export function keyText(sections: Section[], max = 6000): string {
  const picked: { order: number; s: Section; label: string }[] = [];
  for (const s of sections) {
    const i = WANT.findIndex(([re]) => re.test(s.title.trim()));
    if (i >= 0 && s.text.length > 80) picked.push({ order: i, s, label: WANT[i][1] });
  }
  if (!picked.length) return '';
  picked.sort((a, b) => a.order - b.order);
  const share = Math.max(700, Math.floor(max / picked.length));
  let out = '';
  for (const p of picked) {
    if (out.length >= max) break;
    out += `${out ? '\n\n' : ''}${p.label}: ${p.s.text.slice(0, Math.min(share * (p.order === 0 ? 2 : 1), max - out.length))}`;
  }
  return out.slice(0, max);
}

/** Can Lotus read this paper in full? */
export const hasFreeText = (s: Pick<Source, 'pmcid' | 'arxivId'>) => !!(s.pmcid || s.arxivId);

/** The paper's key sections as plain text, or '' when it couldn't be read. */
export async function fetchFullText(s: Pick<Source, 'pmcid' | 'arxivId'>, signal?: AbortSignal, max = 6000): Promise<string> {
  try {
    if (s.pmcid) {
      const { res } = await get(`https://www.ebi.ac.uk/europepmc/webservices/rest/${encodeURIComponent(s.pmcid)}/fullTextXML`, signal);
      if (res?.ok) { const t = keyText(sectionsFromJats(await res.text()), max); if (t) return t; }
    }
    if (s.arxivId) {
      const { res } = await get(`https://arxiv.org/html/${encodeURIComponent(s.arxivId)}`, signal);
      if (res?.ok) return keyText(sectionsFromArxivHtml(await res.text()), max);
    }
  } catch { /* offline, stopped, or the library changed its format: the abstract is used */ }
  return '';
}
