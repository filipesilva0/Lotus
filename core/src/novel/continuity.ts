// 0.51 Novel mode: the checks done in plain code (fast, the same on every PC, never wrong about what
// they find): misspelled names, dead characters who act or speak, phrases the book keeps repeating,
// and the stock phrases of machine-written fiction. The model's own check (writer.ts) handles what
// code can't see: eye colours, who knows what, timeline slips.

import { CLICHES } from './craft';
import type { Card } from './book';

/** Edit distance with swaps (Damerau-Levenshtein, optimal string alignment), stopped early past `max`. */
export function distance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The words that name someone or something in the bible (full names, each part, aliases). */
export function nameParts(cards: Pick<Card, 'name' | 'aliases' | 'kind'>[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of cards) {
    if (c.kind === 'relationship') continue;
    for (const n of [c.name, ...c.aliases]) {
      for (const part of n.split(/[\s-]+/)) {
        const p = part.replace(/[^\p{L}'’]/gu, '');
        if (p.length >= 3 && /^\p{Lu}/u.test(p)) out.set(p, c.name);
      }
    }
  }
  return out;
}

const COMMON_CAPS = new Set(['The', 'They', 'Then', 'There', 'These', 'Those', 'This', 'That', 'What', 'When', 'Where', 'While', 'With', 'Will', 'Would', 'Were', 'Have', 'Here', 'Hers', 'Him', 'His', 'Her', 'And', 'But', 'For', 'Not', 'Now', 'Once', 'Only', 'Over', 'Some', 'Still', 'Even', 'Just', 'Maybe', 'Perhaps', 'Yes', 'Mrs', 'Miss', 'Lord', 'Lady', 'Sir', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'January', 'February', 'March', 'April', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'God', 'Mother', 'Father', 'Mama', 'Papa', 'Captain', 'Doctor', 'King', 'Queen', 'Prince', 'Princess']);

export interface NameSlip { wrong: string; right: string; count: number }

/**
 * Words written like a name that are one letter off a name in the bible ("Jhon" for "John",
 * "Mariah" for "Maria"). A word that is a name of its own in the bible, or a common word, is left alone.
 */
export function nameSlips(text: string, cards: Pick<Card, 'name' | 'aliases' | 'kind'>[]): NameSlip[] {
  const parts = nameParts(cards);
  if (!parts.size) return [];
  const lower = new Set((text.match(/\b\p{Ll}[\p{L}'’]*/gu) ?? []).map((w) => w.toLowerCase()));
  const counts = new Map<string, number>();
  for (const w of text.match(/\b\p{Lu}[\p{Ll}'’]{2,}\b/gu) ?? []) counts.set(w, (counts.get(w) ?? 0) + 1);
  const out: NameSlip[] = [];
  for (const [w, count] of counts) {
    if (parts.has(w) || COMMON_CAPS.has(w) || lower.has(w.toLowerCase())) continue;
    const base = w.replace(/['’]s$/, '');
    if (parts.has(base)) continue;
    let best: { name: string; d: number } | null = null;
    for (const p of parts.keys()) {
      if (p.length < 4 || base.length < 4) continue;
      const max = Math.max(p.length, base.length) >= 7 ? 2 : 1;
      const d = distance(base.toLowerCase(), p.toLowerCase(), max);
      if (d > 0 && d <= max && (!best || d < best.d)) best = { name: p, d };
    }
    if (best) out.push({ wrong: base, right: best.name, count });
  }
  return out;
}

/** Puts the right spelling in place of each slip (whole words only, keeping a possessive 's). */
export function fixNames(text: string, slips: NameSlip[]): string {
  let t = text;
  for (const s of slips) t = t.replace(new RegExp(`\\b${s.wrong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=['’]s\\b|\\b)`, 'gu'), s.right);
  return t;
}

const ACT = '(said|says|asked|asks|replied|replies|answered|shouted|whispered|muttered|called|laughed|smiled|grinned|nodded|shrugged|walked|ran|stood|sat|turned|looked|reached|grabbed|took|opened|closed|stepped|entered|arrived|came|went|followed|waved|winked|frowned|sighed)';
/** Words in a scene's beats that make a dead character's name fine (a memory, a dream, the body). */
const FLASHBACK = /\b(flashback|memory of|remembers? (?:a|the|when|how)|dreams? (?:of|that)|vision of|years (?:ago|earlier|before))\b/i;
const PAST = /\b(memor|remember|flashback|dream|ghost|spirit|vision|funeral|grave|body|corpse|buried|burial|mourn|letter|diary|journal|photo|portrait|recording|before (s?he|they) died|in the past|years ago)\w*/i;

/** Sentences where a character the record says is dead speaks or acts (unless the scene is about the past). */
/** Words before a name that aren't the name ("Old Teodor" is called Teodor). */
export const TITLES = new Set(['old', 'young', 'captain', 'lady', 'lord', 'sir', 'master', 'mistress', 'father', 'mother', 'brother', 'sister', 'doctor', 'dr', 'mr', 'mrs', 'ms', 'king', 'queen', 'prince', 'princess', 'the']);
/** The name people use in the prose: the first part that isn't a title. */
export const callName = (name: string) => name.split(/\s+/).find((p) => !TITLES.has(p.toLowerCase().replace(/\.$/, ''))) ?? name.split(/\s+/)[0];

export function deadActing(text: string, dead: string[], beats = ''): { name: string; sentence: string }[] {
  // Only a scene planned as a memory or flashback lets the dead act; a scene that merely mentions
  // spirits, mourning or a grave does not (0.51 PC test: '"You are too close," Teodor said' in a
  // chapter whose beats mentioned the spirits).
  if (!dead.length || FLASHBACK.test(beats)) return [];
  const out: { name: string; sentence: string }[] = [];
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?…]["”’]?)\s+/);
  for (const name of dead) {
    const first = callName(name);
    const n = first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${n}\\b(?:\\s+\\p{Lu}\\p{Ll}+)?\\s+${ACT}\\b|\\b(said|asked|replied|whispered|shouted|called)\\s+${n}\\b`, 'iu');
    for (const s of sentences) {
      if (re.test(s) && !PAST.test(s)) { out.push({ name, sentence: s.slice(0, 220) }); if (out.length >= 6) return out; }
    }
  }
  return out;
}

const STOP = new Set('a an and the of to in on at for with by from as is was were be been it its he she they i you we his her their my your our that this but or not had have has did do does so if then than there what when where who which into out up down over under like just all'.split(' '));

/**
 * Phrases the book keeps repeating: word runs of `n` that appear at least `min` times, and scene
 * openings used more than once. Runs made only of small words ("and then she") are ignored.
 */
export function repeatedPhrases(texts: string[], n = 5, min = 3, max = 12): string[] {
  const counts = new Map<string, number>();
  for (const t of texts) {
    const words = (t.toLowerCase().match(/[\p{L}'’]+/gu) ?? []);
    const seen = new Set<string>();
    for (let i = 0; i + n <= words.length; i++) {
      const g = words.slice(i, i + n);
      if (g.filter((w) => !STOP.has(w)).length < 2) continue;
      const k = g.join(' ');
      // Counted once per scene: a phrase repeated in many scenes is the habit worth breaking.
      if (seen.has(k)) continue;
      seen.add(k);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  const out = [...counts.entries()].filter(([, c]) => c >= min).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  // Drop phrases inside a longer repeated one.
  const kept: string[] = [];
  for (const p of out) if (!kept.some((k) => k.includes(p) || p.includes(k))) kept.push(p);
  const openings = new Map<string, number>();
  for (const t of texts) {
    const o = (t.trim().toLowerCase().match(/[\p{L}'’]+/gu) ?? []).slice(0, 3).join(' ');
    if (o.split(' ').length === 3) openings.set(o, (openings.get(o) ?? 0) + 1);
  }
  const ops = [...openings.entries()].filter(([, c]) => c >= 2).map(([k]) => `starting a scene with "${k}"`);
  return [...kept.slice(0, max), ...ops.slice(0, 3)];
}

/** Stock phrases found in a text (each once). */
export function clichesIn(text: string): string[] {
  const out: string[] = [];
  for (const c of CLICHES) {
    const m = new RegExp(`\\b${c}`, 'i').exec(text);
    if (m) out.push(m[0]);
  }
  return out;
}

/** The lines of a JSON answer from a model, read leniently (code fences, text around it, trailing commas). */
/** A JSON list from a model's answer. Small models often wrap the list ({"scenes":[...]}) or send a
 *  single item, so this takes the first list inside an object, or the object itself as one item. */
export function jsonList<T>(raw: string): T[] {
  const v = looseJson<unknown>(raw);
  const pick = (x: unknown, depth: number): unknown[] | null => {
    if (Array.isArray(x)) return x;
    if (!x || typeof x !== 'object' || depth > 2) return null;
    for (const y of Object.values(x)) if (Array.isArray(y) && y.some((z) => z && typeof z === 'object')) return y;
    for (const y of Object.values(x)) { const r = pick(y, depth + 1); if (r) return r; }
    return null;
  };
  const list = pick(v, 0) ?? (v && typeof v === 'object' ? [v] : []);
  return list.filter((x): x is T => !!x && typeof x === 'object');
}

export function looseJson<T>(raw: string): T | null {
  const text = raw.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/gi, '');
  const starts = [text.indexOf('{'), text.indexOf('[')].filter((i) => i >= 0);
  if (!starts.length) return null;
  const s = Math.min(...starts);
  const close = text[s] === '{' ? '}' : ']';
  for (let e = text.lastIndexOf(close); e > s; e = text.lastIndexOf(close, e - 1)) {
    const chunk = text.slice(s, e + 1).replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(chunk) as T; } catch { /* try a shorter piece */ }
  }
  // Cut off by the length limit: keep every whole item and close what is still open.
  for (let e = text.lastIndexOf('}'), tries = 0; e > s && tries < 40; e = text.lastIndexOf('}', e - 1), tries++) {
    const chunk = text.slice(s, e + 1);
    const stack: string[] = [];
    let inStr = false;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (inStr) { if (ch === '\\') i++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
      else if (ch === '}' || ch === ']') stack.pop();
    }
    if (inStr) continue;
    try { return JSON.parse((chunk + stack.reverse().join('')).replace(/,\s*([}\]])/g, '$1')) as T; } catch { /* earlier item */ }
  }
  return null;
}

const MARKS = '(scar|scars|tattoo|burn|birthmark|brand|mark|wound|stump|cast)';
const PARTS = '(palm|hand|arm|cheek|eye|leg|shoulder|wrist|temple|ear|foot|side|brow)';
/**
 * Marks the bible puts on one side ("a scar across her LEFT palm") written on the other side in the
 * prose ("the old scar on her right hand"): 0.51 PC test. Returns the fixes, mark by mark.
 */
export function sideSlips(text: string, cards: { name: string; body: string }[]): { wrong: string; right: string }[] {
  const out: { wrong: string; right: string }[] = [];
  const known = new Map<string, 'left' | 'right'>();
  const inCard = new RegExp(`\\b${MARKS}\\b[^.\\n]{0,40}?\\b(left|right)\\b|\\b(left|right)\\b[^.\\n]{0,25}?\\b${MARKS}\\b`, 'gi');
  for (const c of cards) for (const m of c.body.matchAll(inCard)) {
    const mark = (m[1] ?? m[4]).toLowerCase().replace(/s$/, '');
    const side = (m[2] ?? m[3]).toLowerCase() as 'left' | 'right';
    if (known.has(mark) && known.get(mark) !== side) known.set(mark, 'both' as never); else known.set(mark, side);
  }
  for (const [mark, side] of known) {
    if (side !== 'left' && side !== 'right') continue;
    const other = side === 'left' ? 'right' : 'left';
    const re = new RegExp(`\\b${mark}s?\\b[^.!?]{0,20}?\\b(on|across|in|along|of)\\s+(?:her|his|their|the)\\s+${other}\\s+${PARTS}\\b|\\b${other}\\s+${PARTS}\\b[^.!?,;]{0,30}?\\b${mark}s?\\b`, 'gi');
    for (const m of text.matchAll(re)) {
      const wrong = m[0];
      const right = wrong.replace(new RegExp(`\\b${other}\\b`, 'i'), (w) => (w[0] === w[0].toUpperCase() ? side[0].toUpperCase() + side.slice(1) : side));
      out.push({ wrong, right });
    }
  }
  return out;
}
