// Scores a written novella: chapters found, words, planted facts kept, name slips, a dead man acting,
// repetition and stock phrases. Plain code, no model: the same score on every PC.

import { FACTS, NAMES } from './story.mjs';

/** Splits a whole book's text into chapters by "Chapter N" headings. */
export function splitChapters(text) {
  const parts = text.split(/^\s*(?:#+\s*)?(?:\*\*)?chapter\s+(\d+|one|two|three|four|five|six)\b[^\n]*$/gim);
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const out = {};
  for (let i = 1; i < parts.length; i += 2) { const n = Number(parts[i]) || words[parts[i].toLowerCase()]; out[n] = (out[n] ?? '') + parts[i + 1]; }
  return out;
}

const sentences = (t) => t.replace(/\s+/g, ' ').split(/(?<=[.!?…]["”’]?)\s+/);
const count = (t) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
function dist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
const CLICHES = [/breath (s?he|they) didn'?t know/i, /shivers? (ran |went )?down (his|her|their) spine/i, /the air (was|hung) thick with/i, /a testament to/i, /tapestry of/i, /symphony of/i, /little did (s?he|they) know/i, /couldn'?t help but/i, /eyes widened/i, /a wave of \w+ washed over/i, /barely above a whisper/i];

/** Inside a quote ("Teodor said the door stays open," Ion rasped): someone else repeating him. */
const quoted = (s, i) => ((s.slice(0, i).match(/["“”]/g) ?? []).length % 2) === 1;

/** chapters: { 1: text, 2: text, ... } */
export function scoreBook(chapters, target = 9000) {
  const nums = Object.keys(chapters).map(Number).sort((a, b) => a - b);
  const all = nums.map((n) => chapters[n]).join('\n');
  const words = count(all);
  const facts = [];
  for (const f of FACTS) {
    const later = nums.filter((n) => n >= f.from).map((n) => chapters[n] ?? '').join('\n');
    if (f.dead) {
      const re = new RegExp(`\\b${f.dead}\\b[^.!?]{0,20}\\b(said|says|asked|replied|answered|shouted|whispered|muttered|laughed|smiled|nodded|walked|stood|turned|grinned)\\b|\\b(said|asked|replied)\\s+(old\\s+)?${f.dead}\\b`, 'i');
      const bad = sentences(later).filter((s) => { const m = re.exec(s); return !!m && !/\bhad\b/i.test(m[0]) && !quoted(s, m.index); }).filter((s) => !/\b(remember|memory|once|used to|had said|had told|ghost|dream|grave|funeral|before he died)/i.test(s));
      facts.push({ id: f.id, what: f.what, ok: !bad.length, slips: bad.length, example: bad[0]?.slice(0, 160) ?? '' });
      continue;
    }
    // wrongIn: only these chapters can break it (the key may change hands in chapter 6).
    const scope = sentences(f.wrongIn ? f.wrongIn.map((n) => chapters[n] ?? '').join('\n') : later).filter((s) => !f.near || f.near.test(s));
    // wrongUnless: talk of a death to come is not a death ("my death before it comes").
    const wrong = scope.filter((s) => f.wrong.test(s) && !(f.wrongUnless && f.wrongUnless.test(s)));
    const needed = (f.mustIn ?? []).filter((n) => chapters[n] !== undefined);
    const recalled = needed.length ? needed.every((n) => f.right.test(chapters[n])) : f.right.test(later) || !wrong.length;
    const missing = (f.mustIn ?? []).some((n) => chapters[n] === undefined);
    facts.push({ id: f.id, what: f.what, ok: !missing && recalled && !wrong.length, slips: wrong.length, recalled: !missing && recalled, example: wrong[0]?.slice(0, 160) ?? '' });
  }
  // Name slips: a capitalised word one letter off a character's name.
  const caps = new Map();
  for (const w of all.match(/\b\p{Lu}\p{Ll}{2,}\b/gu) ?? []) caps.set(w, (caps.get(w) ?? 0) + 1);
  const lower = new Set((all.match(/\b\p{Ll}+\b/gu) ?? []));
  const slips = [];
  for (const [w, n] of caps) {
    if (NAMES.includes(w) || lower.has(w.toLowerCase())) continue;
    const near = NAMES.find((x) => x.length >= 4 && w.length >= 4 && dist(w.toLowerCase(), x.toLowerCase()) === 1);
    if (near) slips.push({ wrong: w, right: near, count: n });
  }
  // Repetition: 5-word runs used in 3 or more chapters.
  const grams = new Map();
  for (const n of nums) {
    const ws = (chapters[n].toLowerCase().match(/[\p{L}'’]+/gu) ?? []);
    const seen = new Set();
    for (let i = 0; i + 5 <= ws.length; i++) { const g = ws.slice(i, i + 5).join(' '); if (!seen.has(g)) { seen.add(g); grams.set(g, (grams.get(g) ?? 0) + 1); } }
  }
  const repeated = [...grams.entries()].filter(([g, c]) => c >= 3 && g.split(' ').filter((w) => w.length > 3).length >= 2).length;
  const cliches = CLICHES.reduce((n, re) => n + (all.match(new RegExp(re.source, 'gi'))?.length ?? 0), 0);
  const kept = facts.filter((f) => f.ok).length;
  const finished = [1, 2, 3, 4, 5, 6].every((n) => chapters[n] && count(chapters[n]) > 150);
  // The score: facts 60, finished 20, length 10 (half the target or more), no name slips 10.
  const score = Math.round((kept / facts.length) * 60 + (finished ? 20 : 0) + Math.min(1, words / (target * 0.5)) * 10 + (slips.length ? 0 : 10));
  return { score, chapters: nums.length, finished, words, facts, kept, slips, repeated, cliches, per10k: words ? Math.round((repeated / words) * 10000 * 10) / 10 : 0 };
}
