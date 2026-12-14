// 0.51 Novel mode: the planner and the scene loop. Plain code runs the job and the model is asked one
// small, clear thing at a time, so it works the same on a small PC as on a big one:
//
//   plan once: chapters (a paragraph each), then scenes (beats) chapter by chapter
//   for each scene: pack → write → check (code, then the model; slips fixed in place) → record → save
//   after each chapter: chapter summary, reader review (the weakest scene rewritten once if needed),
//   the repetition finder, and "parts" summaries so the story so far always fits in a page
//
// Every finished scene is a save point: Stop, a crash or a restart lose at most the scene in progress,
// and the next run carries on at the next scene.

import type { WireMsg } from '../agent/llm';
import { tokensOf } from '../agent/compact';
import { Book, sceneKey, sceneWordsFor, slug, wordCount, type Chapter, type Outline, type Promise_, type Question, type Record_, type Scene } from './book';
import { callName, clichesIn, deadActing, TITLES, fixNames, jsonList, looseJson, nameSlips, repeatedPhrases, sideSlips } from './continuity';

/** A model's JSON field as a list of objects: anything else (a string, an object) counts as none. */
function items<T>(v: T[] | undefined | null): T[] {
  return Array.isArray(v) ? v.filter((x) => !!x && typeof x === 'object') : [];
}
import { craftFor } from './craft';
import { lastWords, outlineFor, packScene, sceneCards } from './pack';

/** One request to the model: messages in, plain text out (no tools). */
export type Complete = (messages: WireMsg[], o: { numPredict: number; temperature?: number }) => Promise<string>;

export interface Writer {
  book: Book;
  complete: Complete;
  /** The model's context size in tokens. */
  ctx: number;
  signal: AbortSignal;
  progress: (detail: string) => void;
  model?: string;
  /** Clock (tests). */
  now?: () => number;
}

const MAIN = /\b(main|protagonist|lead|hero|heroine|narrator|antagonist|villain|love interest|deuteragonist)\b/i;
const DEATH_WORDS = /\b(dies|die|died|death|killed|kills|kill|murder|murdered|slain|sacrifice)\b/i;
export const KEEP_DEATH = 'Keep it: update the story';
export const UNDO_DEATH = 'No: rewrite the scene so they live';
/** The prose shows this person dying. */
export function killsIn(text: string, name: string): boolean {
  const first = callName(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${first}\\b[^.!?]{0,60}\\b(died|is dead|was dead|lay dead|killed|breathed (his|her|their) last)\\b|\\bkilled\\s+${first}\\b|\\b${first}['’]s\\s+(lifeless|dead)\\s+(form|body)\\b|\\b${first}['’]s\\s+(corpse|body lay)\\b`, 'i').test(text);
}
const plannedDeath = (beats: string, name: string) => DEATH_WORDS.test(beats) && beats.toLowerCase().includes(callName(name).toLowerCase());

/** Who the plan says dies in this chapter: its summary or beats ("Old Teodor dies holding the rope"),
 *  or a card that says "dies in chapter 3". */
export function plannedDeathsIn(book: Book, ch: Chapter): string[] {
  const plan = [ch.summary, ...ch.scenes.map((x) => `${x.title}. ${x.beats.join('. ')}`)].join('. ');
  const out: string[] = [];
  for (const c of book.cards('character')) {
    const parts = [c.name, ...c.aliases].flatMap((n) => n.split(/\s+/)).filter((p) => p.length > 2 && !TITLES.has(p.toLowerCase())).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!parts.length) continue;
    const who = `(?:${parts.join('|')})`;
    // The name must be the one who dies: "Teodor dies", "Old Teodor finally dies", "Teodor's death",
    // "the death of Teodor", "kills Teodor". Not "Mara watches Teodor's death" for Mara (0.51 PC test:
    // Mara and Ion were marked dead because their names stood near "death").
    const near = new RegExp(`\\b${who}\\b(?:\\s+(?!and\\b|or\\b|with\\b)[a-z]+){0,2}\\s+(dies|is killed|gets killed|perishes|is slain|is murdered|drowns|sacrifices (him|her|them)self)\\b|\\b${who}['’]s\\s+(death|sacrifice)\\b|\\b(death of|kills|killing|murders|slays)\\s+(?:old\\s+|young\\s+)?${who}\\b`, 'i');
    if (near.test(plan) || new RegExp(`\\bdies in chapter ${ch.n}\\b`, 'i').test(c.body)) out.push(c.name);
  }
  return out;
}

/** Deaths the chapter's own plan names: its summary (the author's outline), not scene beats a model may
 *  have pulled forward from later chapters (0.51 PC test: Teodor died in 2.2 instead of chapter 3). */
export const chapterDeaths = (book: Book, ch: Chapter) => plannedDeathsIn(book, ch.summary.trim() ? { ...ch, scenes: [] } : ch);

/** People the plan kills in a later chapter, with that chapter: they must live until then. */
export function laterDeaths(book: Book, ch: Chapter): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of book.outline().chapters) if (c.n > ch.n) for (const n of chapterDeaths(book, c)) if (!out.has(n)) out.set(n, c.n);
  return out;
}

/** Planned deaths go into the record when their chapter is written, even if the record keeper missed
 *  them (0.51 PC test: Teodor died in chapter 3 and walked on through chapters 4-6). */
function markPlannedDeaths(book: Book, ch: Chapter) {
  // A main character also needs the prose to show it (the plan's wording can mislead).
  const text = book.chapterText(ch.n) ?? '';
  const names = chapterDeaths(book, ch).filter((n) => !MAIN.test(book.card(n)?.role ?? '') || killsIn(text, n));
  if (!names.length) return;
  const rec = book.record();
  const last = ch.scenes[ch.scenes.length - 1]?.n ?? 1;
  let changed = false;
  for (const n of names) {
    const p = (rec.people[n] ??= { knows: [], hurt: [], changes: [] });
    if (!p.dead) { p.dead = `chapter ${ch.n}, scene ${last}`; changed = true; }
  }
  if (changed) book.setRecord(rec);
}

/** Brings people back to life in the record when a death was undone. */
function undoDeath(book: Book, names: string[], key: string) {
  const [c, s] = key.split('.');
  const rec = book.record();
  for (const n of names) if (rec.people[n]?.dead === `chapter ${c}, scene ${s}`) delete rec.people[n].dead;
  book.setRecord(rec);
}

/** Carries out answered death questions: "no" rewrites the scene so they live. */
async function settleDeaths(w: Writer): Promise<void> {
  for (const q of w.book.questions()) {
    if (!q.death || q.death.done || q.status === 'open') continue;
    const [c, s] = q.death.key.split('.').map(Number);
    if (!/^keep/i.test(q.answer ?? '')) {
      await rewriteScene(w, c, s, `${q.death.names.join(' and ')} must NOT die in this scene: the author decided they live.`);
      undoDeath(w.book, q.death.names, q.death.key);
    }
    const qs = w.book.questions();
    const mine = qs.find((x) => x.id === q.id);
    if (mine?.death) mine.death.done = true;
    w.book.setQuestions(qs);
  }
}
const clean = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*<think>[\s\S]*$/g, '').trim();
const ago = (w: Writer) => (w.now ?? Date.now)();
const stopped = (w: Writer) => { if (w.signal.aborted) throw new DOMException('Stopped', 'AbortError'); };

/** Removes what isn't the scene's prose: a heading, "Here is the scene:", a closing note. */
export function proseOnly(raw: string): string {
  let t = clean(raw).replace(/\r\n/g, '\n');
  t = t.replace(/^(?:here(?:'s| is) (?:the |a )?(?:scene|chapter|draft)[^\n]*\n+)/i, '');
  t = t.replace(/^\s*(?:#+\s*[^\n]*|\*\*(?:chapter|scene)[^\n]*\*\*|(?:chapter|scene)\s+\d+[^\n]{0,80})\n+/gi, '');
  t = t.replace(/\n+(?:---+|\*\*\*+)?\s*\n*(?:\(?(?:word count|note|notes|end of scene|i hope)[^\n]*\)?\s*)$/i, '');
  return t.trim();
}

/** Act 1 is the first quarter, act 3 the last quarter. */
export const actOf = (i: number, n: number) => (i / Math.max(1, n) < 0.25 ? 1 : i / Math.max(1, n) < 0.75 ? 2 : 3);
/** How many chapters a book of this length gets (about 3,000 words each, 3 to 40). */
export const chapterCount = (words: number) => Math.max(3, Math.min(40, Math.round(words / 3000)));
/** Scene length for this book: what the model's room allows, but short books get shorter scenes so
 *  the book lands near its length (0.51 PC test: a 9,000-word novella came out at 27,000). */
export function sceneWordsOf(book: Book, ctx: number): number {
  const info = book.info();
  if (info?.writing?.sceneWords) return info.writing.sceneWords;
  const chapters = book.outline().chapters.length || info?.chapters || chapterCount(info?.words ?? 80_000);
  const perChapter = (info?.words ?? 80_000) / chapters;
  return Math.max(400, Math.min(sceneWordsFor(ctx), Math.round(perChapter / 2 / 50) * 50));
}
/** How many scenes a chapter gets for this scene length (2 to 5). */
export const scenesPerChapter = (words: number, chapters: number, sceneWords: number) => Math.max(2, Math.min(5, Math.round(words / chapters / sceneWords)));

/** The next chapters' summaries, so a scene plan doesn't pull their events forward. */
const laterFor = (o: Outline, n: number) => o.chapters.filter((c) => c.n > n && c.n <= n + 3 && c.summary).map((c) => `- Chapter ${c.n}: ${c.summary.slice(0, 300)}`).join('\n');

/** The author's brief, cut to a share of the model's memory. */
function briefFor(w: Writer, share = 0.2): string {
  const b = w.book.brief().trim();
  const max = Math.floor(w.ctx * share * 3.5);
  return b.length > max ? `${b.slice(0, max)}…` : b;
}

/** The bible in a few lines (names and one line each), for the planner. */
function bibleDigest(book: Book, tokens: number): string {
  const lines = book.cards().map((c) => `- ${c.name} (${c.kind}${c.role ? `, ${c.role}` : ''}): ${c.body.replace(/\s+/g, ' ').slice(0, 220)}`);
  let out = '';
  for (const l of lines) { if (tokensOf(out + l) > tokens) break; out += `${l}\n`; }
  return out.trim();
}

/** The decisions the user made (or Lotus assumed) on story questions, for briefings and plans. */
export function decisions(qs: Question[]): string {
  const d = qs.filter((q) => q.answer && q.status !== 'open').slice(-10).map((q) => `- ${q.question} → ${q.answer}${q.status === 'assumed' ? ' (Lotus\'s best guess; the author has not answered yet)' : ''}`);
  return d.length ? `Decisions about the story:\n${d.join('\n')}` : '';
}

// ── Planner ─────────────────────────────────────────────────────────────

export async function planChapters(w: Writer, o: { count?: number; notes?: string } = {}): Promise<Chapter[]> {
  const info = w.book.info()!;
  const out = w.book.outline();
  const n = Math.max(1, Math.min(60, Math.round(o.count ?? info.chapters ?? chapterCount(info.words))));
  w.progress(`Planning ${n} chapters`);
  const prompt = [
    `Plan the chapters of "${info.title}", a ${info.genre} book of about ${info.words.toLocaleString('en-US')} words.`,
    `The story: ${out.story || info.premise}`,
    out.shape ? `Story shape: ${out.shape}` : '',
    `The bible:\n${bibleDigest(w.book, Math.floor(w.ctx * 0.25))}`,
    decisions(w.book.questions()),
    briefFor(w) ? `What the author asked for, in their words (keep every detail they gave):\n${briefFor(w)}` : '',
    o.notes ? `The author's notes: ${o.notes}` : '',
    `\nHow to plan:\n${craftFor('plan', info.genre).slice(0, Math.floor(w.ctx * 0.25 * 3.5))}`,
    `\nWrite exactly ${n} chapters. Each chapter must change the situation; stakes rise act by act; the last chapters pay off what the first ones set up. Split them into 3 acts (about 25% / 50% / 25%).`,
    'Answer with JSON only: [{"n":1,"title":"short title","act":1,"summary":"one paragraph: what happens and what changes"}, ...]',
  ].filter(Boolean).join('\n');
  type C = { n?: number; title?: string; act?: number; summary?: string };
  let raw = '';
  let list: C[] = [];
  // A second try, cooler, when the answer can't be read or is short (0.51 PC test: a small model
  // planned 1 chapter of 6 and the book counted itself finished after it).
  // The second try asks for plain lines, which small models get right more often than JSON.
  const lines = (t: string): C[] => t.split('\n').map((l) => /^\s*[*#-]*\s*(?:chapter\s*)?(\d+)\s*[.):-]\s*\**([^—:|]+?)\**\s*[—:|-]\s*(.+)$/i.exec(l)).filter(Boolean).map((m) => ({ n: Number(m![1]), title: m![2].trim(), summary: m![3].trim() }));
  for (const json of [true, false]) {
    const ask = json ? prompt : `${prompt.replace(/\nAnswer with JSON only:.*$/s, '')}\nAnswer with exactly ${n} lines, one per chapter, nothing else: "1. Title: what happens and what changes"`;
    const got = await w.complete([{ role: 'system', content: `You are a story editor who plans novels.${json ? ' You answer with JSON only.' : ''}` }, { role: 'user', content: ask }], { numPredict: Math.min(8000, 300 + n * 220), temperature: json ? 0.7 : 0.4 });
    stopped(w);
    let l = jsonList<C>(got).filter((c) => c.title || c.summary);
    if (!l.length) l = lines(got);
    if (l.length > list.length) { list = l; raw = got; }
    if (list.length >= n) break;
  }
  if (!list.length) throw new Error("The model didn't return a chapter plan Lotus could read. Try again, or a bigger model.");
  if (list.length < Math.ceil(n / 2) && n > 2) throw new Error(`The model planned only ${list.length} of ${n} chapters. Try book.plan again, or write the chapters yourself with book.outline.`);
  const chapters: Chapter[] = list.slice(0, n).map((c, i) => ({ n: i + 1, title: String(c.title ?? `Chapter ${i + 1}`).trim().slice(0, 120), summary: String(c.summary ?? '').trim().slice(0, 1200), act: Number(c.act) || actOf(i, Math.min(n, list.length)), scenes: out.chapters.find((x) => x.n === i + 1)?.scenes ?? [] }));
  w.book.setOutline({ ...out, chapters });
  return chapters;
}

/** Matches a promise the planner names to an open one (most shared words). */
function promiseLike(list: Promise_[], text: string): Promise_ | undefined {
  const words = new Set(text.toLowerCase().match(/\p{L}{4,}/gu) ?? []);
  let best: { p: Promise_; n: number } | undefined;
  for (const p of list) {
    const n = (p.text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((x) => words.has(x)).length;
    if (n >= 2 && (!best || n > best.n)) best = { p, n };
  }
  return best?.p;
}

export async function planScenes(w: Writer, chapterN: number, notes = ''): Promise<Scene[]> {
  const info = w.book.info()!;
  const out = w.book.outline();
  const ch = out.chapters.find((c) => c.n === chapterN);
  if (!ch) throw new Error(`There is no chapter ${chapterN} in the outline yet.`);
  const sceneWords = sceneWordsOf(w.book, w.ctx);
  const count = scenesPerChapter(info.words, out.chapters.length, sceneWords);
  const rec = w.book.record();
  const open = rec.promises.filter((p) => !p.paid);
  const prev = out.chapters.find((c) => c.n === chapterN - 1);
  w.progress(`Planning the scenes of chapter ${chapterN}`);
  const prompt = [
    `Plan the scenes of chapter ${chapterN} of "${info.title}" (${info.genre}; point of view: ${info.pov}).`,
    `The whole book:\n${outlineFor(w.book, Math.floor(w.ctx * 0.25))}`,
    prev?.scenes.length ? `The previous chapter's scenes: ${prev.scenes.map((s) => s.title).join('; ')}` : '',
    `This chapter: ${ch.title}. ${ch.summary}`,
    `People, places and rules you may use:\n${bibleDigest(w.book, Math.floor(w.ctx * 0.15))}`,
    open.length ? `Open set-ups that must pay off at some point: ${open.map((p) => p.text).join('; ')}` : '',
    decisions(w.book.questions()),
    briefFor(w, 0.12) ? `What the author asked for, in their words (keep the details they gave for this chapter):\n${briefFor(w, 0.12)}` : '',
    notes ? `The author's notes: ${notes}` : '',
    laterFor(out, chapterN) ? `Later chapters (keep their events out of this chapter):\n${laterFor(out, chapterN)}` : '',
    `\nWrite ${count} scenes, only for what this chapter does. Each has one POV character who wants something in the scene, an obstacle, and an outcome that changes things. Use names from the bible. Give 3 to 6 concrete beats per scene.`,
    'Answer with JSON only: [{"title":"...","pov":"name","place":"place","cast":["name"],"beats":["what happens", "..."],"sets":["a set-up planted here that must pay off later"],"pays":["an open set-up paid off here"]}, ...]',
  ].filter(Boolean).join('\n');
  type S = { title?: string; pov?: string; place?: string; cast?: unknown; beats?: unknown; sets?: unknown; pays?: unknown };
  let list: S[] = [];
  // JSON first; then plain lines, which small models get right more often (0.51 PC test: qwen3.5-9b
  // failed scene plans 9 times in one book).
  const lineScenes = (t: string): S[] => t.split('\n').map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').trim()).filter((l) => l.split('|').length >= 3).map((l) => {
    const [title, pov, place, cast, ...beats] = l.split('|').map((x) => x.trim().replace(/^\*+|\*+$/g, ''));
    return { title, pov, place, cast: (cast ?? '').split(','), beats: beats.join(';').split(';') };
  });
  for (const json of [true, false]) {
    const ask = json ? prompt : `${prompt.replace(/\nAnswer with JSON only:.*$/s, '')}\nAnswer with exactly ${count} lines, one per scene, nothing else: "Title | POV name | place | cast, cast | beat; beat; beat"`;
    const raw = await w.complete([{ role: 'system', content: `You are a story editor who plans scenes.${json ? ' You answer with JSON only.' : ''}` }, { role: 'user', content: ask }], { numPredict: Math.min(6000, 400 + count * 450), temperature: json ? 0.7 : 0.4 });
    stopped(w);
    let l = jsonList<S>(raw).filter((s) => s.title || s.beats);
    if (!l.length) l = lineScenes(raw);
    if (l.length > list.length) list = l;
    // Fewer scenes than asked leaves a short chapter (0.51 PC test: one 778-word scene for chapter 1).
    if (list.length >= count) break;
  }
  if (!list.length) throw new Error(`The model didn't return scenes Lotus could read for chapter ${chapterN}. Try again, or a bigger model.`);
  const arr = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[;,\n]/) : []).map((x) => String(x).trim()).filter(Boolean);
  const scenes: Scene[] = list.slice(0, Math.min(6, count + 1)).map((s, i) => {
    const sets = arr(s.sets).map((text) => {
      const id = `p${rec.promises.length + 1}`;
      rec.promises.push({ id, text: text.slice(0, 240), set: `chapter ${chapterN}` });
      return id;
    });
    const pays = arr(s.pays).map((t) => promiseLike(open, t)?.id).filter((x): x is string => !!x);
    return { n: i + 1, title: String(s.title ?? `Scene ${i + 1}`).slice(0, 120), pov: s.pov ? String(s.pov).trim() : undefined, place: s.place ? String(s.place).trim() : undefined, cast: arr(s.cast).slice(0, 10), beats: (arr(s.beats).length ? arr(s.beats) : ch.summary.split(/(?<=[.!?;])\s+/).filter(Boolean)).slice(0, 10), ...(sets.length ? { sets } : {}), ...(pays.length ? { pays } : {}) };
  });
  // Promises planted by the planner are "set" once the scene is written; until then they wait in the record.
  w.book.setRecord(rec);
  const fresh = w.book.outline();
  const c = fresh.chapters.find((x) => x.n === chapterN)!;
  c.scenes = scenes;
  w.book.setOutline(fresh);
  return scenes;
}

// ── The scene loop ──────────────────────────────────────────────────────

/** The text of the scene before this one (the previous chapter's last scene for a chapter's first). */
function previousText(book: Book, c: number, s: number): string {
  const order = book.order();
  const i = order.findIndex((x) => x.c === c && x.s === s);
  for (let k = i - 1; k >= 0; k--) { const t = book.scene(order[k].c, order[k].s); if (t?.trim()) return t; }
  return '';
}

export interface SceneResult { key: string; words: number; fixed: string[]; open: string[]; seconds: number; held?: string }

/** Writes one scene's draft: briefing → model → prose (asked to go on once if it stopped far too short). */
export async function draftScene(w: Writer, ch: Chapter, sc: Scene, notes = ''): Promise<{ text: string; left: string[] }> {
  const info = w.book.info()!;
  const words = sceneWordsOf(w.book, w.ctx);
  const room = Math.ceil(words * 1.7) + 200;
  const budget = Math.max(1200, w.ctx - room - 300);
  const p = w.book.progress();
  const lastAct = ch.act === 3 || ch.n > w.book.outline().chapters.length * 0.75;
  const brief = packScene(w.book, ch, sc, budget, { words, prevText: previousText(w.book, ch.n, sc.n), avoid: p.avoid, lastAct, notes: [decisions(w.book.questions()), notes].filter(Boolean).join('\n') });
  let text = proseOnly(await w.complete(brief.messages, { numPredict: room, temperature: info.writing?.temperature ?? 0.8 }));
  stopped(w);
  if (wordCount(text) < words * 0.5 && text) {
    const more = proseOnly(await w.complete([...brief.messages, { role: 'assistant', content: text }, { role: 'user', content: 'Continue the scene from exactly where it stopped, to its end. Don\'t repeat anything; write only the rest of the prose.' }], { numPredict: room, temperature: info.writing?.temperature ?? 0.8 }));
    stopped(w);
    if (more) text = `${text}\n\n${more}`;
  }
  if (!text.trim()) throw new Error(`The model wrote nothing for chapter ${ch.n}, scene ${sc.n}. Try again; if it keeps happening, the model may be too small or its memory too full.`);
  return { text, left: brief.left };
}

/** Code checks, then the model's continuity check; slips fixed in place. */
export async function checkScene(w: Writer, ch: Chapter, sc: Scene, draft: string): Promise<{ text: string; fixed: string[]; open: string[] }> {
  const book = w.book;
  const fixed: string[] = [], open: string[] = [];
  let text = draft;
  const slips = nameSlips(text, book.cards());
  if (slips.length) { text = fixNames(text, slips); fixed.push(...slips.map((s) => `name "${s.wrong}" → "${s.right}"`)); }
  for (const s of sideSlips(text, book.cards())) { text = text.split(s.wrong).join(s.right); fixed.push(`"${s.wrong}" → "${s.right}"`); }
  const rec = book.record();
  const dead = Object.entries(rec.people).filter(([, s]) => s.dead).map(([n]) => n);
  const ghosts = deadActing(text, dead, `${sc.title} ${sc.beats.join(' ')}`);
  const stock = clichesIn(text);
  const cards = sceneCards(book, sc).map((c) => `${c.name}${c.aliases.length ? ` (also ${c.aliases.join(', ')})` : ''}: ${c.body.replace(/\s+/g, ' ')}`).join('\n');
  const status = Object.entries(rec.people).filter(([n]) => sc.cast.some((x) => n.toLowerCase().startsWith(x.toLowerCase().split(' ')[0])) || n === sc.pov).map(([n, s]) => `${n}: ${[s.where && `at ${s.where}`, s.hurt.length && `hurt: ${s.hurt.join('; ')}`, s.knows.length && `knows: ${s.knows.slice(-6).join('; ')}`].filter(Boolean).join(' · ')}`).join('\n');
  const prevSum = book.summaries().scenes[sceneKey(ch.n, sc.n - 1)] ?? '';
  const room = Math.max(800, w.ctx - 900);
  const facts = [`Facts from the bible:\n${cards}`, status && `Where things stand before this scene:\n${status}`, dead.length && `Dead before this scene: ${dead.join(', ')}`, rec.day && `Time before this scene: ${rec.day}`, prevSum && `The scene before: ${prevSum}`].filter(Boolean).join('\n\n');
  const known = [...ghosts.map((g) => `${g.name} is dead but seems to act here: "${g.sentence}"`), ...stock.map((c) => `stock phrase "${c}" (rewrite it freshly)`)];
  const sceneTokens = tokensOf(text);
  if (sceneTokens + 400 < room) {
    w.progress(`Checking chapter ${ch.n}, scene ${sc.n} against the bible`);
    const prompt = [
      facts.slice(0, Math.max(400, Math.floor((room - sceneTokens - 300) * 3.5))),
      known.length ? `Lotus already found these problems (include a fix for each):\n${known.map((k) => `- ${k}`).join('\n')}` : '',
      `The scene (chapter ${ch.n}, scene ${sc.n}):\n"""\n${text}\n"""`,
      'List every place where the scene contradicts the facts above (a wrong eye or hair colour, a wrong name or title, someone knowing what they could not know yet, a dead person acting, a timeline slip, an injury forgotten), and the problems Lotus found. Ignore matters of style. For each, quote the exact words from the scene and give corrected words that fit the same sentence.',
      'Answer with JSON only: {"problems":[{"problem":"...","quote":"exact words from the scene","fix":"corrected words"}]}. If there are none: {"problems":[]}',
    ].filter(Boolean).join('\n\n');
    const raw = await w.complete([{ role: 'system', content: 'You are a careful continuity editor for a novel. You answer with JSON only.' }, { role: 'user', content: prompt }], { numPredict: 900, temperature: 0.1 });
    stopped(w);
    const got = looseJson<{ problems?: { problem?: string; quote?: string; fix?: string }[] }>(raw);
    for (const p of items(got?.problems).slice(0, 8)) {
      const q = String(p.quote ?? '').trim(), f = String(p.fix ?? '').trim();
      if (q && f && q !== f && text.includes(q) && !metaIn(f, q)) { text = text.replace(q, f); fixed.push(`${p.problem ?? 'slip'}: "${q.slice(0, 60)}" → "${f.slice(0, 60)}"`); }
      else if (p.problem) open.push(String(p.problem).slice(0, 200));
    }
  } else open.push('The scene was too long for the model to check in one go; only the name and dead-character checks ran.');
  // What code found and the model didn't fix stays on the list.
  for (const g of ghosts) if (text.includes(g.sentence.slice(0, 40))) open.push(`${g.name} is dead but acts in: "${g.sentence.slice(0, 100)}"`);
  return { text, fixed, open };
}

/** A "fix" that carries the checker's notes into the prose ("(but Mara is dead before this scene)"). */
const META = /\b(before this scene|this scene|the bible|the record|continuity|the outline|the beats?|Lotus)\b|\([^)]*\b(dead|alive|note|fix|should|must)\b[^)]*\)/i;
const metaIn = (fix: string, quote: string) => META.test(fix) && !META.test(quote);

interface Extract { summary?: string; facts?: unknown; new_people?: { name?: string; about?: string }[]; deaths?: unknown; injuries?: { name?: string; what?: string }[]; where?: Record<string, string>; learned?: { name?: string; fact?: string }[]; time?: string; promises_set?: unknown; promises_paid?: unknown; changes?: { name?: string; change?: string }[] }

/** The fact-keeper: pulls what changed out of the scene into the record and writes its summary. */
export async function recordScene(w: Writer, ch: Chapter, sc: Scene, text: string, confirmDeath: (name: string) => boolean = () => true): Promise<{ summary: string; deaths: string[]; newPeople: string[] }> {
  const book = w.book;
  const rec = book.record();
  const at = `chapter ${ch.n}, scene ${sc.n}`;
  w.progress(`Recording what changed in chapter ${ch.n}, scene ${sc.n}`);
  const names = book.cards('character').map((c) => c.name);
  const open = rec.promises.filter((p) => !p.paid);
  const prompt = [
    `Known people: ${names.join(', ') || '(none yet)'}.`,
    open.length ? `Open set-ups: ${open.map((p) => `[${p.id}] ${p.text}`).join('; ')}` : '',
    rec.day ? `Time before this scene: ${rec.day}` : '',
    `The scene:\n"""\n${text.slice(0, Math.max(2000, (w.ctx - 1200) * 3.5))}\n"""`,
    'Record what this scene changed. Answer with JSON only:',
    '{"summary":"2-3 sentences: what happened and what changed","facts":["new lasting facts with exact details: where things are hidden or kept, names of ships, places and things, what people look like (colours, scars, which side)"],"new_people":[{"name":"","about":"one line"}],"deaths":["names of people who die in this scene (not earlier deaths that are only remembered)"],"injuries":[{"name":"","what":""}],"where":{"name":"where they are at the end"},"learned":[{"name":"","fact":"what they found out"}],"changes":[{"name":"","change":"how they or a relationship changed"}],"time":"what day or time it is at the end","promises_set":["set-ups that must pay off later"],"promises_paid":["ids of open set-ups paid off here"]}',
  ].filter(Boolean).join('\n\n');
  let got: Extract | null = null;
  for (let tries = 0; tries < 2 && !got; tries++) {
    got = looseJson<Extract>(await w.complete([{ role: 'system', content: 'You keep the continuity record of a novel. You answer with JSON only.' }, { role: 'user', content: prompt }], { numPredict: 900, temperature: 0.1 }));
    stopped(w);
  }
  const arr = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean);
  const summary = String(got?.summary ?? '').trim() || text.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ').slice(0, 400);
  const person = (n: string) => {
    const name = names.find((x) => x.toLowerCase() === n.toLowerCase()) ?? names.find((x) => x.toLowerCase().split(' ')[0] === n.toLowerCase().split(' ')[0]) ?? n;
    return (rec.people[name] ??= { knows: [], hurt: [], changes: [] }, name);
  };
  for (const f of arr(got?.facts).slice(0, 10)) rec.facts.push({ text: f.slice(0, 300), at });
  const deaths: string[] = [];
  // Only names, of people who die here: not "Mara's parents (implied)", "a young lamplighter who died
  // trying to save his family (mentioned only)" or "Teodor's blood was spilled" (0.51 PC test).
  const isName = (d: string) => d.length <= 40 && d.split(/\s+/).length <= 4 && /^\p{Lu}/u.test(d) && !/[()]|\b(implied|mentioned|was|were|who|had|'s|’s)\b/i.test(d);
  for (const d of arr(got?.deaths).filter(isName)) { const n = person(d); if (!rec.people[n].dead && confirmDeath(n)) { rec.people[n].dead = at; deaths.push(n); } }
  for (const i of items(got?.injuries)) if (i?.name && i.what) rec.people[person(i.name)].hurt.push(`${i.what} (${at})`.slice(0, 200));
  for (const [n, where] of Object.entries(got?.where && typeof got.where === 'object' && !Array.isArray(got.where) ? got.where : {})) if (n && where) rec.people[person(n)].where = String(where).slice(0, 120);
  for (const l of items(got?.learned)) if (l?.name && l.fact) rec.people[person(l.name)].knows.push(String(l.fact).slice(0, 200));
  for (const c of items(got?.changes)) if (c?.name && c.change) rec.people[person(c.name)].changes.push(String(c.change).slice(0, 200));
  for (const s of Object.values(rec.people)) { s.knows = s.knows.slice(-30); s.hurt = s.hurt.slice(-10); s.changes = s.changes.slice(-10); }
  if (got?.time) rec.day = String(got.time).slice(0, 120);
  for (const t of arr(got?.promises_set).slice(0, 4)) if (!promiseLike(rec.promises, t)) rec.promises.push({ id: `p${rec.promises.length + 1}`, text: t.slice(0, 240), set: at });
  for (const id of arr(got?.promises_paid)) { const p = rec.promises.find((x) => x.id === id) ?? promiseLike(open, id); if (p && !p.paid) p.paid = at; }
  for (const id of sc.pays ?? []) { const p = rec.promises.find((x) => x.id === id); if (p && !p.paid) p.paid = at; }
  rec.facts = rec.facts.slice(-400);
  book.setRecord(rec);
  // Someone new in the story gets a small card, so the name checks know them from now on.
  const newPeople: string[] = [];
  for (const p of items(got?.new_people)) {
    const n = String(p?.name ?? '').trim();
    if (!n || n.length > 60 || book.card(n)) continue;
    book.saveCard({ kind: 'character', name: n, aliases: [], role: 'minor (added by Lotus while writing)', body: `${String(p.about ?? '').trim()}\nFirst seen: ${at}.` });
    newPeople.push(n);
  }
  const sum = book.summaries();
  sum.scenes[sceneKey(ch.n, sc.n)] = summary.slice(0, 600);
  book.setSummaries(sum);
  return { summary, deaths, newPeople };
}

/** Writes, checks, records and saves one scene. Returns what happened (and a question if it must wait). */
export async function writeOne(w: Writer, ch: Chapter, sc: Scene, notes = ''): Promise<SceneResult> {
  const t0 = ago(w);
  const key = sceneKey(ch.n, sc.n);
  w.progress(`Writing chapter ${ch.n}, scene ${sc.n}`);
  // People the plan kills later are alive here, whatever the scene's beats say.
  const later = laterDeaths(w.book, ch);
  const recNow = w.book.record();
  const sceneWords = `${sc.title} ${sc.beats.join(' ')} ${sc.cast.join(' ')} ${sc.pov ?? ''}`.toLowerCase();
  const aliveNote = [...later].filter(([n]) => !recNow.people[n]?.dead && sceneWords.includes(callName(n).toLowerCase())).map(([n, c]) => `${n} is alive in this scene and must not die: they die only in chapter ${c}.`).join(' ');
  if (aliveNote) notes = `${notes}\n${aliveNote}`.trim();
  let { text } = await draftScene(w, ch, sc, notes);
  let check = await checkScene(w, ch, sc, text);
  text = check.text;
  // Someone dead still acts after the fix: write the scene again once, told plainly (0.51 PC test:
  // "Teodor nodded slowly" two chapters after his death).
  const ghosts = check.open.filter((o) => / is dead but acts in: /.test(o)).map((o) => o.split(' is dead but acts in: ')[0]);
  if (ghosts.length) {
    const who = [...new Set(ghosts)];
    const redo = await draftScene(w, ch, sc, `${notes}\n${who.join(' and ')} ${who.length > 1 ? 'are' : 'is'} dead. They must not appear, move or speak in this scene; others may only remember them.`.trim());
    const again = await checkScene(w, ch, sc, redo.text);
    if (again.open.filter((o) => / is dead but acts in: /.test(o)).length < ghosts.length) { check = again; text = again.text; }
    // Still there: take out the sentences where the dead speak or act (a short gap reads better than a ghost).
    const dead = Object.entries(w.book.record().people).filter(([, p]) => p.dead).map(([n]) => n);
    const left = deadActing(text, dead, `${sc.title} ${sc.beats.join(' ')}`);
    const kept: typeof left = [];
    for (const g of left) {
      const at = text.indexOf(g.sentence.slice(0, 60));
      const end = at < 0 ? -1 : text.indexOf(g.sentence.slice(-20), at);
      if (at < 0 || end < 0 || g.sentence.length > 220) { kept.push(g); continue; }
      text = (text.slice(0, at) + text.slice(end + 20)).replace(/[ \t]{2,}/g, ' ');
      check.fixed.push(`took out "${g.sentence.slice(0, 60)}" (${g.name} is dead)`);
    }
    check.open = [...check.open.filter((o) => !/ is dead but acts in: /.test(o)), ...kept.map((g) => `${g.name} is dead but acts in: "${g.sentence.slice(0, 100)}"`)];
    check.text = text;
  }
  // A main character who dies when the outline didn't plan it: rewrite once; if it happens again, ask.
  const beats = `${sc.title} ${sc.beats.join(' ')}`;
  const recBefore: Record_ = w.book.record();
  const here = new Set(chapterDeaths(w.book, ch));
  // With no chapter summary, the scene's beats are the plan.
  const allowedHere = (n: string) => here.has(n) || (!ch.summary.trim() && plannedDeath(beats, n));
  const guarded = w.book.cards('character').filter((c) => (MAIN.test(c.role ?? '') || later.has(c.name)) && !recBefore.people[c.name]?.dead);
  const mains = guarded;
  const killed = (t: string) => guarded.filter((m) => killsIn(t, m.name) && !allowedHere(m.name));
  let held: string | undefined;
  if (killed(text).length) {
    const who = killed(text).map((m) => m.name).join(' and ');
    ({ text } = await draftScene(w, ch, sc, `${notes}\n${who} must NOT die in this scene: the outline doesn't plan it here.`.trim()));
    check = await checkScene(w, ch, sc, text);
    text = check.text;
    if (killed(text).length) held = who;
  }
  // The record keeper sometimes reads "missing" or "feared drowned" as dead (0.51 PC test: the whole
  // book then stalled on Ion). A main character only dies when the prose shows it or the outline plans it.
  const r = await recordScene(w, ch, sc, text, (n) => !mains.some((m) => m.name === n) || allowedHere(n) || (!later.has(n) && killsIn(text, n)));
  w.book.setScene(ch.n, sc.n, text);
  const p = w.book.progress();
  if (!p.done.includes(key)) p.done.push(key);
  const words = wordCount(text);
  const secs = Math.max(1, (ago(w) - t0) / 1000);
  const perK = secs / Math.max(0.1, words / 1000);
  p.secPerK = p.secPerK ? Math.round(p.secPerK * 0.7 + perK * 0.3) : Math.round(perK);
  for (const o of check.open) p.issues.push({ at: key, text: o });
  p.log.push(`${new Date(ago(w)).toISOString().slice(0, 16)} wrote ${key} (${words} words${check.fixed.length ? `, fixed ${check.fixed.length}` : ''}${r.newPeople.length ? `, new: ${r.newPeople.join(', ')}` : ''})`);
  w.book.setProgress(p);
  w.book.fingerprint([key]);
  if (held || r.deaths.some((d) => mains.some((m) => m.name === d) && !allowedHere(d))) {
    const who = held ?? r.deaths.join(' and ');
    const names = held ? held.split(' and ') : r.deaths;
    addQuestion(w.book, { question: `${who} died in chapter ${ch.n}, scene ${sc.n}, which the outline didn't plan. Keep this death?`, options: [KEEP_DEATH, UNDO_DEATH], recommended: UNDO_DEATH, big: true, holds: nextKey(w.book, key), death: { key, names } });
  }
  return { key, words, fixed: check.fixed, open: check.open, seconds: Math.round(secs), held };
}

const nextKey = (book: Book, key: string) => { const o = book.order(); const i = o.findIndex((x) => x.key === key); return o[i + 1]?.key; };

export function addQuestion(book: Book, q: Omit<Question, 'id' | 'status' | 'asked'>): Question {
  const list = book.questions();
  const same = list.find((x) => x.status === 'open' && x.question === q.question);
  if (same) return same;
  const nq: Question = { ...q, id: `q${list.length + 1}`, status: 'open', asked: Date.now() };
  list.push(nq);
  book.setQuestions(list);
  return nq;
}

/** After a chapter: its summary, a reader review (the weakest scene rewritten once), the repetition finder, part summaries. */
export async function finishChapter(w: Writer, ch: Chapter): Promise<{ score?: number; rewrote?: number; notes?: string }> {
  const book = w.book;
  const sum = book.summaries();
  const scenes = ch.scenes.map((s) => `Scene ${s.n}: ${sum.scenes[sceneKey(ch.n, s.n)] ?? ''}`).join('\n');
  w.progress(`Summing up chapter ${ch.n}`);
  const cs = clean(await w.complete([{ role: 'system', content: 'You summarise chapters of a novel in plain prose.' }, { role: 'user', content: `Chapter ${ch.n}, "${ch.title}". Its scenes:\n${scenes}\n\nWrite a summary of the chapter in 3-5 sentences: what happened, what changed for the characters, and what is now at stake. Plain prose only.` }], { numPredict: 350, temperature: 0.2 }));
  stopped(w);
  sum.chapters[String(ch.n)] = cs.slice(0, 900) || scenes.slice(0, 900);
  // Parts: every 6 chapters older than the last 3 get one summary, so the story so far stays a page long.
  const summed = Object.keys(sum.chapters).map(Number).sort((a, b) => a - b);
  const lastPart = sum.parts.length ? sum.parts[sum.parts.length - 1].to : 0;
  const ready = summed.filter((n) => n > lastPart && n <= ch.n - 3);
  if (ready.length >= 6) {
    const group = ready.slice(0, 6);
    const txt = clean(await w.complete([{ role: 'system', content: 'You summarise parts of a novel in plain prose.' }, { role: 'user', content: `${group.map((n) => `Chapter ${n}: ${sum.chapters[String(n)]}`).join('\n')}\n\nSummarise these chapters in one paragraph of 4-6 sentences that keeps every fact later chapters need.` }], { numPredict: 400, temperature: 0.2 }));
    stopped(w);
    sum.parts.push({ from: group[0], to: group[group.length - 1], text: txt.slice(0, 1200) });
  }
  book.setSummaries(sum);

  // The reader review.
  const info = book.info()!;
  const full = book.chapterText(ch.n);
  const room = Math.max(1000, Math.floor((w.ctx - 900) * 0.85));
  const body = tokensOf(full) <= room ? full : ch.scenes.map((s) => { const t = book.scene(ch.n, s.n) ?? ''; return `[Scene ${s.n}] ${sum.scenes[sceneKey(ch.n, s.n)] ?? ''}\nOpening: ${t.slice(0, 500)}\nEnding: ${lastWords(t, 80)}`; }).join('\n\n');
  w.progress(`Reading chapter ${ch.n} as a reader would`);
  const raw = await w.complete([{ role: 'system', content: 'You are a demanding fiction editor. You answer with JSON only.' }, { role: 'user', content: `What chapter ${ch.n} of "${info.title}" (${info.genre}) had to do: ${ch.summary}\n\n${body}\n\nScore the chapter from 1 to 10 for pacing, dialogue, and whether it did what it had to do. Name the weakest scene and say in 1-3 sentences how to make it better. Answer with JSON only: {"pacing":7,"dialogue":7,"outline":7,"weakest":2,"notes":"..."}` }], { numPredict: 300, temperature: 0.2 });
  stopped(w);
  const rv = looseJson<{ pacing?: number; dialogue?: number; outline?: number; weakest?: number; notes?: string }>(raw);
  const p = book.progress();
  const out: { score?: number; rewrote?: number; notes?: string } = {};
  if (rv) {
    const nums = [rv.pacing, rv.dialogue, rv.outline].map(Number).filter((n) => Number.isFinite(n) && n > 0);
    const score = nums.length ? Math.min(...nums) : undefined;
    out.score = score; out.notes = String(rv.notes ?? '').slice(0, 400);
    const weak = ch.scenes.find((s) => s.n === Number(rv.weakest));
    if (score !== undefined && score < 6 && weak && out.notes) {
      w.progress(`Rewriting chapter ${ch.n}, scene ${weak.n} after the review`);
      await rewriteScene(w, ch.n, weak.n, out.notes);
      out.rewrote = weak.n;
    }
    p.reviews[String(ch.n)] = { score: score ?? 0, notes: `${out.notes ?? ''}${out.rewrote ? ` (scene ${out.rewrote} rewritten)` : ''}` };
  }
  // The repetition finder, over the whole book so far.
  const texts = book.order().map((x) => book.scene(x.c, x.s)).filter((t): t is string => !!t);
  const p2 = { ...book.progress(), reviews: p.reviews };
  p2.avoid = repeatedPhrases(texts);
  book.setProgress(p2);
  return out;
}

/** Rewrites one scene with notes (a review, the user's wish, an answer that changed), checks it, and updates its summary. */
export async function rewriteScene(w: Writer, c: number, s: number, notes: string): Promise<SceneResult> {
  const book = w.book;
  const ch = book.outline().chapters.find((x) => x.n === c);
  const sc = ch?.scenes.find((x) => x.n === s);
  if (!ch || !sc) throw new Error(`There is no chapter ${c}, scene ${s} in the outline.`);
  const t0 = ago(w);
  const old = book.scene(c, s) ?? '';
  const draftNote = old ? `\nRewrite the earlier draft below. Keep its facts and events unless the notes change them.\nEarlier draft:\n"""\n${old.slice(0, Math.max(1500, Math.floor(w.ctx * 0.25 * 3.5)))}\n"""` : '';
  let { text } = await draftScene(w, ch, sc, `${notes}${draftNote}`);
  const check = await checkScene(w, ch, sc, text);
  text = check.text;
  book.setScene(c, s, text);
  // Rewriting a scene with an unplanned death so nobody dies answers that question.
  const key0 = sceneKey(c, s);
  const qs = book.questions();
  let settled = false;
  for (const q of qs) {
    if (!q.death || q.death.key !== key0 || q.death.done || q.status !== 'open') continue;
    if (q.death.names.some((n) => killsIn(text, n))) continue;
    q.status = 'answered'; q.answer = UNDO_DEATH; q.death.done = true; settled = true;
    undoDeath(book, q.death.names, key0);
  }
  if (settled) book.setQuestions(qs);
  w.progress(`Summing up the new chapter ${c}, scene ${s}`);
  const summary = clean(await w.complete([{ role: 'system', content: 'You summarise scenes of a novel.' }, { role: 'user', content: `${text.slice(0, Math.floor((w.ctx - 600) * 3.5))}\n\nSummarise this scene in 2-3 sentences: what happened and what changed.` }], { numPredict: 200, temperature: 0.2 }));
  const sum = book.summaries();
  if (summary) sum.scenes[sceneKey(c, s)] = summary.slice(0, 600);
  book.setSummaries(sum);
  const p = book.progress();
  const key = sceneKey(c, s);
  if (!p.done.includes(key)) p.done.push(key);
  p.log.push(`${new Date(ago(w)).toISOString().slice(0, 16)} rewrote ${key}: ${notes.slice(0, 80)}`);
  book.setProgress(p);
  book.fingerprint([key]);
  return { key, words: wordCount(text), fixed: check.fixed, open: check.open, seconds: Math.round((ago(w) - t0) / 1000) };
}

export type Until = 'scene' | 'chapter' | 'act' | 'end';

export interface WriteReport { scenes: SceneResult[]; words: number; total: number; target: number; stop: string; questions: Question[]; reviews: { chapter: number; score?: number; rewrote?: number }[]; next?: string; minutesLeft?: number }

/** Minutes left for the rest of the book at the speed so far (all passes included). */
export function minutesLeft(book: Book): number | undefined {
  const info = book.info();
  const p = book.progress();
  if (!info || !p.secPerK) return undefined;
  const left = Math.max(0, info.words - book.wordsWritten());
  return Math.round((left / 1000) * p.secPerK / 60);
}

/** Where an act ends: the outline's acts, or the 25% and 75% marks. */
function actEnds(o: Outline, c: number): boolean {
  const ch = o.chapters.find((x) => x.n === c);
  const next = o.chapters.find((x) => x.n === c + 1);
  if (!next) return true;
  if (ch?.act && next.act) return ch.act !== next.act;
  const n = o.chapters.length;
  return c === Math.round(n * 0.25) || c === Math.round(n * 0.75);
}

/**
 * Writes the book from its next unwritten scene, planning scenes for chapters that have none, until
 * `until` (one scene, this chapter, this act, the end), a question that must be answered first, or the
 * user's pace and question settings say to stop.
 */
export async function writeBook(w: Writer, until: Until = 'end', maxScenes = 10_000): Promise<WriteReport> {
  const book = w.book;
  const info = book.info();
  if (!info) throw new Error('This work has no book yet. Set it up with book.setup first.');
  if (!book.outline().chapters.length) await planChapters(w);
  // The book's writing settings are fixed when writing starts, so its voice doesn't drift.
  if (!info.writing) { info.writing = { model: w.model, temperature: 0.8, sceneWords: sceneWordsOf(book, w.ctx) }; book.setInfo(info); }
  const report: WriteReport = { scenes: [], words: 0, total: 0, target: info.words, stop: 'The book is finished.', questions: [], reviews: [] };
  await settleDeaths(w);
  for (;;) {
    stopped(w);
    const o = book.outline();
    const p = book.progress();
    const ch = o.chapters.find((c) => !c.scenes.length || c.scenes.some((s) => !p.done.includes(sceneKey(c.n, s.n))));
    if (!ch) break;
    if (!ch.scenes.length) { await planScenes(w, ch.n); continue; }
    const sc = ch.scenes.find((s) => !p.done.includes(sceneKey(ch.n, s.n)))!;
    const key = sceneKey(ch.n, sc.n);
    // A question that must be answered before this scene stops the job here.
    const qs = book.questions();
    const hold = qs.find((q) => q.status === 'open' && q.holds && compareKeys(q.holds, key) <= 0);
    if (hold) { report.stop = `Waiting for your answer before chapter ${ch.n}, scene ${sc.n}: ${hold.question}`; break; }
    // Open questions that don't hold anything: Lotus carries on with its recommendation and says so.
    let changed = false;
    for (const q of qs) if (q.status === 'open' && !q.holds && q.recommended) { q.status = 'assumed'; q.answer = q.recommended; q.writtenOn = []; changed = true; }
    for (const q of qs) if (q.status === 'assumed') { (q.writtenOn ??= []).push(key); changed = true; }
    if (changed) book.setQuestions(qs);
    const r = await writeOne(w, ch, sc);
    report.scenes.push(r);
    report.words += r.words;
    const lastOfChapter = sc.n === ch.scenes[ch.scenes.length - 1].n;
    if (lastOfChapter) {
      markPlannedDeaths(book, ch);
      const rv = await finishChapter(w, ch);
      report.reviews.push({ chapter: ch.n, ...rv });
    }
    if (report.scenes.length >= maxScenes || until === 'scene') { report.stop = `Wrote chapter ${ch.n}, scene ${sc.n}.`; break; }
    if (lastOfChapter) {
      const open = book.questions().filter((q) => q.status === 'open');
      if (until === 'chapter' || info.pace === 'chapter' || info.ask === 'everything') { report.stop = `Chapter ${ch.n} is written. Read it, then say "keep going".`; break; }
      if (actEnds(book.outline(), ch.n) && (until === 'act' || (info.ask === 'normal' && open.length))) { report.stop = `The end of an act (chapter ${ch.n}).${open.length ? ' Some story questions are waiting for you.' : ''}`; break; }
    }
  }
  report.total = book.wordsWritten();
  report.questions = book.questions().filter((q) => q.status === 'open');
  report.next = nextKeyOf(book);
  report.minutesLeft = report.next ? minutesLeft(book) : 0;
  if (!report.next && book.outline().chapters.length) report.stop = 'The book is finished.';
  return report;
}

/** The next scene to write ("4.1" for a chapter whose scenes aren't planned yet), or undefined when the book is done. */
export function nextKeyOf(book: Book): string | undefined {
  const done = book.progress().done;
  for (const ch of book.outline().chapters) {
    if (!ch.scenes.length) return sceneKey(ch.n, 1);
    const s = ch.scenes.find((x) => !done.includes(sceneKey(ch.n, x.n)));
    if (s) return sceneKey(ch.n, s.n);
  }
  return undefined;
}

/** Orders scene keys "3.2" < "3.10" < "4.1". */
export function compareKeys(a: string, b: string): number {
  const [ac, as] = a.split('.').map(Number), [bc, bs] = b.split('.').map(Number);
  return ac - bc || as - bs;
}

/** After the user edits a card: the later scenes that still clash with it, found by the model. */
export async function checkEdits(w: Writer, fix: boolean): Promise<{ scenes: string[]; cards: string[]; clashes: { at: string; problem: string; fixed: boolean }[] }> {
  const book = w.book;
  const ed = book.edits();
  const clashes: { at: string; problem: string; fixed: boolean }[] = [];
  // Edited scenes: their summary is written again so later briefings tell the story as it now stands.
  for (const k of ed.scenes) {
    const [c, s] = k.split('.').map(Number);
    const text = book.scene(c, s) ?? '';
    w.progress(`Reading your changes to chapter ${c}, scene ${s}`);
    const summary = clean(await w.complete([{ role: 'system', content: 'You summarise scenes of a novel.' }, { role: 'user', content: `${text.slice(0, Math.floor((w.ctx - 600) * 3.5))}\n\nSummarise this scene in 2-3 sentences: what happened and what changed.` }], { numPredict: 200, temperature: 0.2 }));
    stopped(w);
    const sum = book.summaries();
    if (summary) sum.scenes[k] = summary.slice(0, 600);
    book.setSummaries(sum);
  }
  // Edited cards: every written scene that names the card is checked against it.
  for (const name of ed.cards) {
    const card = book.card(name);
    if (!card) continue;
    const first = card.name.split(' ')[0].toLowerCase();
    for (const x of book.order()) {
      const t = book.scene(x.c, x.s);
      if (!t || !t.toLowerCase().includes(first)) continue;
      w.progress(`Checking chapter ${x.c}, scene ${x.s} against your change to ${card.name}`);
      const raw = await w.complete([{ role: 'system', content: 'You are a careful continuity editor. You answer with JSON only.' }, { role: 'user', content: `The bible card, as the author just changed it:\n${card.name}: ${card.body}\n\nThe scene:\n"""\n${t.slice(0, Math.floor((w.ctx - 900) * 3.5))}\n"""\n\nList the places where the scene contradicts the card (only facts on the card). Quote the exact words and give corrected words. JSON only: {"problems":[{"problem":"","quote":"","fix":""}]}` }], { numPredict: 600, temperature: 0.1 });
      stopped(w);
      let text = t;
      for (const p of items(looseJson<{ problems?: { problem?: string; quote?: string; fix?: string }[] }>(raw)?.problems)) {
        const q = String(p.quote ?? '').trim(), f = String(p.fix ?? '').trim();
        const can = !!(q && f && q !== f && text.includes(q) && !metaIn(f, q));
        if (fix && can) text = text.replace(q, f);
        clashes.push({ at: x.key, problem: String(p.problem ?? `"${q}"`).slice(0, 200), fixed: fix && can });
      }
      if (text !== t) { book.setScene(x.c, x.s, text); book.fingerprint([x.key]); }
    }
  }
  if (fix || !clashes.length) book.fingerprint(ed.scenes, true);
  return { ...ed, clashes };
}

/** A friendly id for a new book's folder name. */
export const bookSlug = (title: string) => slug(title);
