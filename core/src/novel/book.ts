// 0.51 Novel mode: the book folder. A book lives on disk, not in the model's head, in a folder the
// user can open and edit (Lotus Studio/Work/<id>/Book):
//
//   book.json            title, genre, length, point of view, how often Lotus asks, the writing settings
//   style.md             the style guide and a sample page in the voice the user wants
//   bible/<kind>/<n>.md  one card per character, place, thing, group, world rule or relationship
//   outline.json         the story on one page, every chapter in a paragraph, every scene as beats
//   record.json          the running record: who is where, knows what, is hurt or dead; the day; promises
//   summaries.json       a summary per scene, per chapter and per part ("the story so far")
//   scenes/c01-s02.md    the text of each scene
//   progress.json        which scenes are done, save points, speed, and fingerprints to notice edits
//   questions.json       questions for the user about the story, with Lotus's recommendation

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomic } from '../agent/notes';

export type CardKind = 'character' | 'place' | 'thing' | 'group' | 'rule' | 'relationship';
export const CARD_KINDS: CardKind[] = ['character', 'place', 'thing', 'group', 'rule', 'relationship'];
const KIND_DIR: Record<CardKind, string> = { character: 'characters', place: 'places', thing: 'things', group: 'groups', rule: 'world', relationship: 'relationships' };

export type AskLevel = 'everything' | 'normal' | 'big';
export type Pace = 'book' | 'chapter';

export interface BookInfo {
  title: string;
  genre: string;
  premise: string;
  /** Target length in words. */
  words: number;
  /** Chapters the user asked for (otherwise from the length). */
  chapters?: number;
  pov: string;
  tense: 'past' | 'present';
  audience?: string;
  /** How often Lotus asks the user: everything, normal (bible, outline, end of each act), only big turns. */
  ask: AskLevel;
  /** Write the whole book in one go, or stop after each chapter for the user to read. */
  pace: Pace;
  /** Fixed for the whole book once writing starts, so the voice doesn't drift (quality guard). */
  writing?: { model?: string; temperature: number; sceneWords: number };
  created: number;
}

export interface Card { kind: CardKind; name: string; aliases: string[]; role?: string; body: string; file: string }

export interface Scene {
  n: number;
  title: string;
  pov?: string;
  place?: string;
  cast: string[];
  beats: string[];
  /** Promise ids this scene sets up or pays off (filled by the planner when it knows). */
  sets?: string[];
  pays?: string[];
}
export interface Chapter { n: number; title: string; summary: string; act?: number; scenes: Scene[] }
export interface Outline { story: string; shape?: string; chapters: Chapter[]; approved?: { story?: boolean; chapters?: boolean; scenes?: boolean } }

export interface CharState { where?: string; knows: string[]; hurt: string[]; dead?: string; changes: string[] }
export interface Promise_ { id: string; text: string; set: string; paid?: string }
export interface Record_ {
  day: string;
  people: Record<string, CharState>;
  facts: { text: string; at: string }[];
  promises: Promise_[];
}

export interface Summaries { scenes: Record<string, string>; chapters: Record<string, string>; parts: { from: number; to: number; text: string }[] }

export interface Question {
  id: string;
  question: string;
  options: string[];
  recommended?: string;
  /** Changes the story (a death, a twist, the ending): writing holds back only on these if they can't be undone. */
  big: boolean;
  /** Writing stops before this scene ("3.2") until answered. */
  holds?: string;
  status: 'open' | 'answered' | 'assumed';
  answer?: string;
  asked: number;
  /** Scenes written on the recommended answer before the user answered (to redo if they chose otherwise). */
  writtenOn?: string[];
  /** The user answered differently from Lotus's guess after scenes were written on the guess. */
  redo?: boolean;
  /** An unplanned death: the scene and who died. done once the answer was carried out. */
  death?: { key: string; names: string[]; done?: boolean };
}

export interface Progress {
  done: string[];
  /** Fingerprint of each scene's text and each card when Lotus last saved it, to notice the user's edits. */
  hashes: Record<string, string>;
  cards: Record<string, string>;
  /** Seconds per 1,000 words, all passes included (for "about 2 h left"). */
  secPerK?: number;
  issues: { at: string; text: string }[];
  reviews: Record<string, { score: number; notes: string }>;
  /** Phrases the book keeps repeating (quality guard), refreshed after each chapter. */
  avoid: string[];
  log: string[];
}

export const sceneKey = (c: number, s: number) => `${c}.${s}`;
const pad = (n: number) => String(n).padStart(2, '0');
export const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'card';
export const hash = (s: string) => createHash('sha1').update(s.replace(/\r\n/g, '\n').trim()).digest('hex').slice(0, 16);
export const wordCount = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

const readJson = <T>(p: string, d: T): T => { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return d; } };

/** Parses a card file: a "# Name" line, then "Key: value" lines (aliases, role), then the details. */
export function parseCard(text: string, kind: CardKind, file: string): Card {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let name = '', role: string | undefined;
  let aliases: string[] = [];
  const body: string[] = [];
  for (const l of lines) {
    const h = /^#\s+(.+)$/.exec(l);
    if (h && !name) { name = h[1].trim(); continue; }
    const a = /^(aliases|also called|role)\s*:\s*(.*)$/i.exec(l);
    if (a && !body.some((b) => b.trim())) {
      if (/role/i.test(a[1])) role = a[2].trim() || undefined;
      else aliases = a[2].split(/[,;]/).map((x) => x.trim()).filter(Boolean);
      continue;
    }
    body.push(l);
  }
  return { kind, name: name || file.replace(/\.md$/, ''), aliases, role, body: body.join('\n').trim(), file };
}

export function cardText(c: Pick<Card, 'name' | 'aliases' | 'role' | 'body'>): string {
  return [`# ${c.name}`, ...(c.role ? [`Role: ${c.role}`] : []), ...(c.aliases.length ? [`Aliases: ${c.aliases.join(', ')}`] : []), '', c.body.trim(), ''].join('\n');
}

export const emptyRecord = (): Record_ => ({ day: '', people: {}, facts: [], promises: [] });
export const emptyProgress = (): Progress => ({ done: [], hashes: {}, cards: {}, issues: [], reviews: {}, avoid: [], log: [] });

export class Book {
  readonly dir: string;
  constructor(workDir: string) { this.dir = join(workDir, 'Book'); }

  static at(workDir?: string): Book | null {
    if (!workDir) return null;
    const b = new Book(workDir);
    return b.exists() ? b : null;
  }

  exists() { return existsSync(join(this.dir, 'book.json')); }
  private p(...parts: string[]) { return join(this.dir, ...parts); }
  private put(rel: string[], text: string) { mkdirSync(join(this.p(...rel), '..'), { recursive: true }); writeAtomic(this.p(...rel), text); }

  info(): BookInfo | null { return readJson<BookInfo | null>(this.p('book.json'), null); }
  setInfo(i: BookInfo) { this.put(['book.json'], JSON.stringify(i, null, 2)); }

  style(): string { try { return readFileSync(this.p('style.md'), 'utf8'); } catch { return ''; } }
  setStyle(text: string) { this.put(['style.md'], text.trim() + '\n'); }
  /** 0.51: what the author asked for, in their own words (plans and briefings check details against it). */
  brief(): string { try { return readFileSync(this.p('brief.md'), 'utf8'); } catch { return ''; } }
  setBrief(text: string) { this.put(['brief.md'], text.trim() + '\n'); }

  cards(kind?: CardKind): Card[] {
    const out: Card[] = [];
    for (const k of kind ? [kind] : CARD_KINDS) {
      const d = this.p('bible', KIND_DIR[k]);
      if (!existsSync(d)) continue;
      for (const f of readdirSync(d).filter((x) => x.endsWith('.md')).sort()) {
        try { out.push(parseCard(readFileSync(join(d, f), 'utf8'), k, `bible/${KIND_DIR[k]}/${f}`)); } catch { /* unreadable card */ }
      }
    }
    return out;
  }
  /** Finds a card by name or alias (any case). */
  card(name: string): Card | null {
    const n = name.trim().toLowerCase();
    if (!n) return null;
    const all = this.cards();
    return all.find((c) => c.name.toLowerCase() === n) ?? all.find((c) => c.aliases.some((a) => a.toLowerCase() === n)) ?? all.find((c) => c.name.toLowerCase().split(/\s+/)[0] === n) ?? null;
  }
  saveCard(c: Omit<Card, 'file'>): Card {
    const old = this.card(c.name);
    const rel = old && old.kind === c.kind ? old.file : `bible/${KIND_DIR[c.kind]}/${slug(c.name)}.md`;
    if (old && old.kind !== c.kind) rmSync(this.p(old.file), { force: true });
    const card = { ...c, file: rel };
    this.put(rel.split('/'), cardText(card));
    return card;
  }
  removeCard(name: string): boolean {
    const c = this.card(name);
    if (!c) return false;
    rmSync(this.p(c.file), { force: true });
    return true;
  }

  outline(): Outline { return readJson<Outline>(this.p('outline.json'), { story: '', chapters: [] }); }
  setOutline(o: Outline) {
    o.chapters.sort((a, b) => a.n - b.n);
    for (const c of o.chapters) c.scenes.sort((a, b) => a.n - b.n);
    this.put(['outline.json'], JSON.stringify(o, null, 2));
    this.put(['outline.md'], outlineText(o, true));
  }

  record(): Record_ { return { ...emptyRecord(), ...readJson<Partial<Record_>>(this.p('record.json'), {}) }; }
  setRecord(r: Record_) { this.put(['record.json'], JSON.stringify(r, null, 2)); }

  summaries(): Summaries { return { scenes: {}, chapters: {}, parts: [], ...readJson<Partial<Summaries>>(this.p('summaries.json'), {}) }; }
  setSummaries(s: Summaries) { this.put(['summaries.json'], JSON.stringify(s, null, 2)); }

  progress(): Progress { return { ...emptyProgress(), ...readJson<Partial<Progress>>(this.p('progress.json'), {}) }; }
  setProgress(p: Progress) { p.log = p.log.slice(-80); p.issues = p.issues.slice(-200); this.put(['progress.json'], JSON.stringify(p, null, 2)); }

  questions(): Question[] { return readJson<Question[]>(this.p('questions.json'), []); }
  setQuestions(q: Question[]) { this.put(['questions.json'], JSON.stringify(q, null, 2)); }

  scenePath(c: number, s: number) { return this.p('scenes', `c${pad(c)}-s${pad(s)}.md`); }
  scene(c: number, s: number): string | null { try { return readFileSync(this.scenePath(c, s), 'utf8'); } catch { return null; } }
  setScene(c: number, s: number, text: string) { mkdirSync(this.p('scenes'), { recursive: true }); writeAtomic(this.scenePath(c, s), text.trim() + '\n'); }

  /** A chapter's text, its scenes joined by a scene break. */
  chapterText(c: number): string {
    const ch = this.outline().chapters.find((x) => x.n === c);
    if (!ch) return '';
    return ch.scenes.map((s) => this.scene(c, s.n)).filter((t): t is string => !!t?.trim()).map((t) => t.trim()).join('\n\n* * *\n\n');
  }

  /** Every scene of the outline, in reading order, with whether it is written. */
  order(): { c: number; s: number; key: string; chapter: Chapter; scene: Scene }[] {
    return this.outline().chapters.flatMap((ch) => ch.scenes.map((sc) => ({ c: ch.n, s: sc.n, key: sceneKey(ch.n, sc.n), chapter: ch, scene: sc })));
  }

  wordsWritten(): number {
    let n = 0;
    for (const x of this.order()) { const t = this.scene(x.c, x.s); if (t) n += wordCount(t); }
    return n;
  }

  /** Scenes and cards the user changed since Lotus last saved them (Lotus re-checks what they touch). */
  edits(): { scenes: string[]; cards: string[] } {
    const p = this.progress();
    const scenes = Object.entries(p.hashes).filter(([k, h]) => {
      const [c, s] = k.split('.').map(Number);
      const t = this.scene(c, s);
      return t !== null && hash(t) !== h;
    }).map(([k]) => k);
    const cards = this.cards().filter((c) => p.cards[c.file] && p.cards[c.file] !== hash(cardText(c))).map((c) => c.name);
    return { scenes, cards };
  }

  /** Notes the current text of scenes and cards as Lotus's own (after Lotus writes or the user's edits are handled). */
  fingerprint(scenes: string[] = [], allCards = false) {
    const p = this.progress();
    for (const k of scenes) { const [c, s] = k.split('.').map(Number); const t = this.scene(c, s); if (t !== null) p.hashes[k] = hash(t); }
    if (allCards) for (const c of this.cards()) p.cards[c.file] = hash(cardText(c));
    this.setProgress(p);
  }

  mtime(): number { try { return statSync(this.p('progress.json')).mtimeMs; } catch { return 0; } }
}

/** The outline as text (for the model and outline.md). `beats` adds every scene's beats. */
export function outlineText(o: Outline, beats = false, only?: number): string {
  const out: string[] = [];
  if (o.story && only === undefined) out.push(`Story: ${o.story.trim()}`, '');
  for (const ch of o.chapters) {
    if (only !== undefined && ch.n !== only) continue;
    out.push(`Chapter ${ch.n}: ${ch.title}${ch.act ? ` (act ${ch.act})` : ''}${ch.summary ? ` - ${ch.summary}` : ''}`);
    if (beats) for (const s of ch.scenes) {
      out.push(`  Scene ${s.n}: ${s.title}${s.pov ? ` | POV ${s.pov}` : ''}${s.place ? ` | at ${s.place}` : ''}${s.cast.length ? ` | with ${s.cast.join(', ')}` : ''}`);
      for (const b of s.beats) out.push(`    - ${b}`);
    }
  }
  return out.join('\n');
}

/** How long a book of this kind usually is, in words. */
export function lengthWords(v: unknown): number {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  const s = String(v ?? '').toLowerCase();
  // A number the user gave wins over the kind ("a novella of about 9,000 words" is 9,000, not 30,000:
  // 0.51 PC test, Gemma wrote 25,000 words).
  const m = /(\d[\d,.]*)\s*(k\b)?/i.exec(s);
  const num = m ? Number(m[1].replace(/[,.](?=\d{3}\b)/g, '').replace(/,/g, '.')) * (m[2] ? 1000 : 1) : NaN;
  if (Number.isFinite(num) && num >= 500) return Math.round(Math.min(250_000, Math.max(1500, num)));
  if (/short story/.test(s)) return 6000;
  if (/novelette/.test(s)) return 15000;
  if (/novella/.test(s)) return 30000;
  if (Number.isFinite(n) && n > 0) return Math.round(Math.min(250_000, Math.max(1500, /k\b/.test(s) ? n * 1000 : n)));
  return 80000;
}

/** Scene length for the model's memory size (smaller PCs write shorter scenes; quality stays the same). */
export function sceneWordsFor(ctx: number): number {
  if (ctx <= 8192) return 800;
  if (ctx <= 16384) return 1200;
  if (ctx <= 32768) return 1500;
  return 2000;
}
