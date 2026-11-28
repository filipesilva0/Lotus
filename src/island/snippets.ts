// 0.26: saved snippets and links on the island. One click copies a snippet (or opens a link); text you
// use often (an address, a reply, a sign-off) or links you open every day.

export interface Snippet { id: string; label: string; text: string }

export const MAX_SNIPPETS = 12;

/** A web address on its own (opened in the browser instead of copied). */
export const isLink = (text: string) => /^https?:\/\/[^\s]+$/i.test(text.trim());

/** A short name for a new snippet: the site for a link, else the first few words. */
export function snippetLabel(text: string): string {
  const t = text.trim();
  if (isLink(t)) {
    try { return new URL(t).hostname.replace(/^www\./, ''); } catch { /* fall through */ }
  }
  const first = t.split('\n')[0].replace(/\s+/g, ' ');
  return first.length > 24 ? `${first.slice(0, 22).trimEnd()}…` : first;
}

export function addSnippet(list: Snippet[], text: string, label?: string, at = Date.now()): Snippet[] {
  const t = text.trim();
  if (!t || list.some((s) => s.text === t) || list.length >= MAX_SNIPPETS) return list;
  return [...list, { id: `s${at.toString(36)}`, label: (label ?? '').trim() || snippetLabel(t), text: t.slice(0, 5000) }];
}

export const removeSnippet = (list: Snippet[], id: string): Snippet[] => list.filter((s) => s.id !== id);
export const renameSnippet = (list: Snippet[], id: string, label: string): Snippet[] => list.map((s) => (s.id === id ? { ...s, label: label.trim() || s.label } : s));
