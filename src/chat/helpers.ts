import { ChatMessage, ChatSession, ContextItem, ContextChunk } from '../types/lotus';
import { uid } from '../lib/persist';
import { searchPassages } from '../lib/docSearch';

export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

export { TEXT_EXT } from '../lib/fileKinds';

/** Split text into chunks on line boundaries. The size follows the VRAM auto-scaler (bigger context → bigger chunks). */
export function chunkText(text: string, size = 1500): ContextChunk[] {
  const out: ContextChunk[] = [];
  let cur = '';
  // 0.33: the page (or slide) each chunk starts on, from the "## Page 3" lines documents are read with.
  let page: string | undefined, startPage: string | undefined;
  const push = (t: string) => out.push({ id: uid('ck'), text: t, on: true, ...(startPage ? { page: startPage } : {}) });
  for (const line of text.split('\n')) {
    if (cur.length + line.length + 1 > size && cur) { push(cur); cur = ''; }
    const m = /^## (Page|Slide) (\d+)\s*$/.exec(line);
    if (m) page = `${m[1].toLowerCase()} ${m[2]}`;
    if (!cur) startPage = page;
    cur += (cur ? '\n' : '') + line;
    while (cur.length > size * 2) { push(cur.slice(0, size)); cur = cur.slice(size); startPage = page; }
  }
  if (cur.trim()) push(cur);
  return out;
}

export function contextItemFromText(name: string, text: string, chunkSize = 1500): ContextItem {
  return { id: uid('ctx'), name, kind: 'file', chunks: chunkText(text, chunkSize) };
}

/** Text that is sent with each request: enabled chunks only, plus any @mentioned files forced on. */
export function contextPayload(items: ContextItem[] | undefined, force: string[] = [], budgetChars = Infinity, query = ''): string {
  // Forced (@mentioned) files go first so they survive the budget; chunks past the budget are left out.
  const list = [...(items ?? [])].sort((a, b) => Number(force.includes(b.name)) - Number(force.includes(a.name)));
  // 0.33: when everything doesn't fit (a big PDF), the parts that best match the message go first,
  // instead of only the first pages. Each part says which page it is from, so the reply can cite it.
  const total = list.reduce((n, it) => n + it.chunks.filter((c) => c.on || force.includes(it.name)).reduce((m, c) => m + c.text.length, 0), 0);
  let rank: Map<string, number> | null = null;
  if (total > budgetChars && query.trim()) {
    const all = list.flatMap((it) => it.chunks.filter((c) => c.on && !force.includes(it.name)).map((c) => ({ file: c.id, label: c.page ?? '', n: 0, text: c.text })));
    rank = new Map(searchPassages(all, query, all.length).map((h, i) => [h.file, i]));
  }
  let left = budgetChars, cut = 0;
  const keep = new Set<string>();
  const order = list.flatMap((it) => it.chunks.filter((c) => c.on || force.includes(it.name)).map((c) => ({ it, c, forced: force.includes(it.name) })));
  const pri = (x: (typeof order)[number]) => (x.forced ? -1 : rank ? rank.get(x.c.id) ?? 1e9 : 0);
  for (const x of [...order].sort((a, b) => pri(a) - pri(b))) {
    if (x.c.text.length > left) { cut++; continue; }
    left -= x.c.text.length;
    keep.add(x.c.id);
  }
  const parts = list.map((it) => {
    const kept = it.chunks.filter((c) => keep.has(c.id)).map((c) => (c.page && !/^## (Page|Slide) \d+/.test(c.text) ? `(${c.page})\n${c.text}` : c.text));
    return kept.length ? `### ${it.name}\n${kept.join('\n…\n')}` : '';
  }).filter(Boolean);
  const note = cut ? `\n(${cut} more part${cut > 1 ? 's were' : ' was'} left out to fit the context window${rank ? '; the parts that best match the question were kept' : ''}.)` : '';
  const cite = list.some((it) => it.chunks.some((c) => c.page)) ? ' When you use them, say which file and page ("report.pdf, page 12").' : '';
  return parts.length ? `\n\nThe user mounted these references. Use them when relevant.${cite}\n\n${parts.join('\n\n')}${note}` : '';
}

export function contextTokens(items: ContextItem[] | undefined): number {
  return estimateTokens((items ?? []).flatMap((i) => i.chunks.filter((c) => c.on)).map((c) => c.text).join(''));
}

/** Explicit, deterministic triggers only: the user must say "remember …" or "from now on …". */
export function detectMemory(text: string): { kind: 'memory' | 'instruction'; text: string } | null {
  const t = text.trim();
  const rem = t.match(/^(?:please\s+)?remember(?:\s+that)?[:,]?\s+(.{3,240})$/i);
  if (rem) return { kind: 'memory', text: rem[1].replace(/[.!\s]+$/, '') };
  const ins = t.match(/^(?:from now on|going forward|always)[,:]?\s+(.{3,240})$/i);
  if (ins) return { kind: 'instruction', text: ins[1].replace(/[.!\s]+$/, '') };
  return null;
}

export function artifactsFrom(messages: ChatMessage[]): { id: string; lang: string; code: string; msgId: string; title: string }[] {
  const out: { id: string; lang: string; code: string; msgId: string; title: string }[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    const re = /```([a-zA-Z0-9+#-]*)\n([\s\S]*?)(```|$)/g;
    let x: RegExpExecArray | null, i = 0;
    while ((x = re.exec(m.content))) {
      const lang = (x[1] || 'text').toLowerCase();
      if (lang === 'choices') continue; // options cards, not code
      if (x[2].trim().split('\n').length < 3 && !['html', 'svg'].includes(lang)) continue;
      out.push({ id: `${m.id}-${i}`, lang, code: x[2], msgId: m.id, title: `${lang.toUpperCase()} · ${x[2].trim().split('\n')[0].slice(0, 36) || 'snippet'}` });
      i++;
    }
  }
  return out;
}

export const newSession = (model: string, extra: Partial<ChatSession> = {}): ChatSession => ({
  id: uid('chat'), title: 'New conversation', model, updatedAt: 'Just now', category: 'General', ts: Date.now(), messages: [], ...extra,
});
