// 0.26: clipboard history. Off until you turn it on. Only text, only on this PC (kept in Lotus's own
// settings store), never from password managers (the app shell skips copies they mark as private),
// and anything that looks like a password or key is not kept either.

export interface ClipEntry { id: string; text: string; at: number; pinned?: boolean }

export const CLIP_HISTORY_KEY = 'lotus.island.clips.v1';
export const CLIP_HISTORY_MAX = 50;
/** Very long copies are kept shortened (the whole thing is still on the clipboard while it's there). */
export const CLIP_TEXT_MAX = 20_000;

/**
 * Looks like a password, key or code: one "word" with no spaces, mixing letters with digits or symbols.
 * A plain word ("hello"), a number or a link is fine; "Tr0ub4dor&3" and "sk-abc123..." are not kept.
 */
export function looksSecret(text: string): boolean {
  const t = text.trim();
  if (!t || /\s/.test(t)) return false;
  if (/^https?:\/\/\S+$/i.test(t) && !/[?&](token|key|code|secret|sig|password)=/i.test(t)) return false;
  if (/^[\p{L}'-]+$/u.test(t) || /^[\d.,:/+-]+$/.test(t)) return false;
  if (t.length < 6 || t.length > 200) return t.length > 200;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^\p{L}\d]/u].filter((r) => r.test(t)).length;
  return kinds >= 2;
}

/** Add a copy: newest first, the same text moves to the top (keeping its pin), pinned ones are never pushed out. */
export function addClip(list: ClipEntry[], text: string, at: number, max = CLIP_HISTORY_MAX): ClipEntry[] {
  const t = text.replace(/\r\n/g, '\n');
  if (!t.trim() || looksSecret(t)) return list;
  const kept = t.length > CLIP_TEXT_MAX ? t.slice(0, CLIP_TEXT_MAX) : t;
  const old = list.find((c) => c.text === kept);
  const entry: ClipEntry = { id: old?.id ?? `c${at.toString(36)}${Math.round(Math.random() * 1e4).toString(36)}`, text: kept, at, pinned: old?.pinned };
  const rest = list.filter((c) => c.text !== kept);
  const next = [entry, ...rest];
  // Trim the oldest unpinned ones.
  let extra = next.length - max;
  if (extra <= 0) return next;
  const out: ClipEntry[] = [];
  for (let i = next.length - 1; i >= 0; i--) { if (extra > 0 && !next[i].pinned && i > 0) { extra--; continue; } out.unshift(next[i]); }
  return out;
}

/** Search: every word must appear (any order, any case). Pinned first, then newest. */
export function searchClips(list: ClipEntry[], q: string): ClipEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = words.length ? list.filter((c) => { const t = c.text.toLowerCase(); return words.every((w) => t.includes(w)); }) : list;
  return [...hit.filter((c) => c.pinned), ...hit.filter((c) => !c.pinned)];
}

export const toggleClipPin = (list: ClipEntry[], id: string): ClipEntry[] => list.map((c) => (c.id === id ? { ...c, pinned: !c.pinned } : c));
export const removeClip = (list: ClipEntry[], id: string): ClipEntry[] => list.filter((c) => c.id !== id);
/** "Clear" keeps the pinned ones. */
export const clearClips = (list: ClipEntry[]): ClipEntry[] => list.filter((c) => c.pinned);

/** "just now", "4 min", "2 h", "yesterday", "3 days". */
export function clipAge(at: number, now: number): string {
  const m = Math.floor((now - at) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'yesterday' : `${d} days`;
}

export function parseClips(raw: string | null): ClipEntry[] {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((c) => c && typeof c.text === 'string' && typeof c.at === 'number').map((c) => ({ id: String(c.id ?? c.at), text: c.text, at: c.at, pinned: !!c.pinned })) : [];
  } catch { return []; }
}
