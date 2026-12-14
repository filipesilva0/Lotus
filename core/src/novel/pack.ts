// 0.51 Novel mode: the scene briefing. The model never sees the whole book: for each scene Lotus packs
// what that scene needs, in order of importance, and stops when the model's memory is full, so a
// small PC gets a smaller briefing, never a broken one:
//   1 the style guide and sample page (the voice anchor), 2 this scene's beats, 3 the cards of who and
//   where, 4 the last page word for word, 5 the story so far, 6 the record for the cast, 7 earlier
//   facts the scene touches, 8 promises, 9 phrases to avoid.

import { tokensOf } from '../agent/compact';
import type { WireMsg } from '../agent/llm';
import { outlineText, sceneKey, type Book, type BookInfo, type Card, type Chapter, type Scene } from './book';
import { WRITE_RULES } from './craft';

const cut = (s: string, tokens: number) => {
  const max = Math.max(0, Math.floor(tokens * 3.5));
  if (s.length <= max) return s;
  const piece = s.slice(0, max);
  const end = Math.max(piece.lastIndexOf('\n'), piece.lastIndexOf('. '));
  return `${end > max * 0.6 ? piece.slice(0, end + 1) : piece}…`;
};
/** The last `words` words of a text, starting at a sentence when one starts close by. */
export function lastWords(text: string, words: number): string {
  const ws = text.trim().split(/\s+/);
  if (ws.length <= words) return text.trim();
  const tail = ws.slice(-words).join(' ');
  const s = tail.search(/[.!?…]["”’]?\s+\p{Lu}/u);
  return s >= 0 && s < tail.length * 0.3 ? tail.slice(s + 1).trim().replace(/^["”’]\s*/, '') : `…${tail}`;
}

export interface Briefing { messages: WireMsg[]; tokens: number; parts: { name: string; tokens: number }[]; left: string[] }

/** Who is in the scene: the POV first, then the cast, then the place, then anything named in the beats. */
export function sceneCards(book: Book, sc: Scene, chapterSummary?: string): Card[] {
  const all = book.cards();
  const byName = (n: string) => all.find((c) => c.name.toLowerCase() === n.toLowerCase()) ?? all.find((c) => c.aliases.some((a) => a.toLowerCase() === n.toLowerCase())) ?? all.find((c) => c.name.toLowerCase().split(/\s+/)[0] === n.toLowerCase().split(/\s+/)[0] && c.kind === 'character');
  const out: Card[] = [];
  const add = (c: Card | undefined) => { if (c && !out.includes(c)) out.push(c); };
  if (sc.pov) add(byName(sc.pov));
  for (const n of sc.cast) add(byName(n));
  if (sc.place) add(byName(sc.place));
  const beats = `${sc.title} ${sc.beats.join(' ')} ${chapterSummary ?? ''}`.toLowerCase();
  for (const c of all) if (c.kind !== 'relationship' && [c.name, ...c.aliases].some((n) => n.length > 2 && beats.includes(n.toLowerCase()))) add(c);
  // Cards whose text the scene's words point at ("the same ferry" → the card that names the Grey Gull).
  const want = keyWords(beats);
  const hits = all.filter((c) => !out.includes(c) && c.kind !== 'relationship').map((c) => ({ c, n: [...keyWords(`${c.name} ${c.body}`)].filter((x) => want.has(x)).length })).filter((x) => x.n >= 1);
  hits.sort((a, b) => b.n - a.n);
  for (const h of hits.slice(0, 3)) add(h.c);
  // Relationships between people who are both in the scene.
  const names = out.filter((c) => c.kind === 'character').map((c) => c.name.toLowerCase().split(/\s+/)[0]);
  for (const c of all) if (c.kind === 'relationship' && names.filter((n) => c.name.toLowerCase().includes(n)).length >= 2) add(c);
  // World rules are short and always matter.
  for (const c of all) if (c.kind === 'rule') add(c);
  return out;
}

const SMALL = new Set('that this with from they them their there then than what when where which while into onto over under about after before again also back been being both could each even ever every have here just like made make many more most much must only other same some such take than very were will would your she her his him and the was had for not but'.split(' '));
const keyWords = (t: string) => new Set((t.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((x) => !SMALL.has(x)).map((x) => x.replace(/(ies|es|s)$/, '')));

/** Facts from the record that this scene's words point at ("fetches the key" → "she hid the key in the
 *  blue teapot"), best first. The 0.51 PC test showed set-ups planted early being forgotten later. */
export function factsFor(book: Book, ch: Chapter, sc: Scene, max = 8): string[] {
  const want = keyWords(`${sc.title} ${sc.beats.join(' ')} ${sc.place ?? ''} ${ch.summary}`);
  const rec = book.record();
  const scored = rec.facts.map((f, i) => {
    const ws = keyWords(f.text);
    let n = 0;
    for (const w of ws) if (want.has(w)) n++;
    return { f, n, i };
  }).filter((x) => x.n >= 1);
  scored.sort((a, b) => b.n - a.n || b.i - a.i);
  // What earlier scenes did ("she hid the key in the blue teapot") counts as a fact too.
  const sum = book.summaries();
  for (const [k, t] of Object.entries(sum.scenes)) {
    const [c] = k.split('.').map(Number);
    if (c >= ch.n) continue;
    let n = 0;
    for (const x of keyWords(t)) if (want.has(x)) n++;
    if (n >= 2) scored.push({ f: { text: t, at: `chapter ${c}, scene ${k.split('.')[1]}` }, n: n - 1, i: -1 });
  }
  // So does the plan of earlier chapters: the author's own outline often holds the detail ("she hides
  // it in the blue teapot") that the prose summaries dropped (0.51 PC test: 7 of 8 books lost it).
  for (const c of book.outline().chapters) {
    if (c.n >= ch.n) continue;
    const bits = [...c.summary.split(/(?<=[.!?])\s+/), ...c.scenes.flatMap((x) => x.beats)];
    for (const t of bits) {
      if (t.trim().length < 12) continue;
      let n = 0;
      for (const x of keyWords(t)) if (want.has(x)) n++;
      if (n >= 1) scored.push({ f: { text: `${t.trim()} (planned)`, at: `chapter ${c.n}` }, n: n - 0.5, i: -2 });
    }
  }
  // And the author's own brief, which no model can have dropped.
  for (const t of book.brief().split(/(?<=[.!?])\s+|\n+/)) {
    if (t.trim().length < 12) continue;
    let n = 0;
    for (const x of keyWords(t)) if (want.has(x)) n++;
    if (n >= 2) scored.push({ f: { text: `${t.trim().replace(/^[-*\d.\s]+/, '')} (the author's brief)`, at: 'the brief' }, n: n - 0.25, i: -3 });
  }
  scored.sort((a, b) => b.n - a.n || b.i - a.i);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of scored) {
    const k = x.f.text.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x.f.at === 'the brief' ? `- ${x.f.text}` : `- ${x.f.text} (${x.f.at})`);
    if (out.length >= max) break;
  }
  return out;
}

/** The story so far: parts (older), chapter summaries (recent), this chapter's scene summaries. */
export function storySoFar(book: Book, ch: number, sc: number, tokens: number): string {
  const sum = book.summaries();
  const lines: string[] = [];
  const recent: string[] = [];
  for (let c = ch - 1; c >= 1; c--) {
    const t = sum.chapters[String(c)];
    if (!t) continue;
    const line = `Chapter ${c}: ${t}`;
    if (tokensOf([...recent, line].join('\n')) > tokens * 0.6) break;
    recent.unshift(line);
  }
  const first = recent.length ? Number(/^Chapter (\d+)/.exec(recent[0])?.[1] ?? ch) : ch;
  const older = sum.parts.filter((p) => p.to < first).map((p) => `Chapters ${p.from}-${p.to}: ${p.text}`);
  lines.push(...older, ...recent);
  const here: string[] = [];
  for (let s = 1; s < sc; s++) { const t = sum.scenes[sceneKey(ch, s)]; if (t) here.push(`Scene ${s}: ${t}`); }
  if (here.length) lines.push(`Earlier in chapter ${ch}:`, ...here);
  return cut(lines.join('\n'), tokens);
}

export function writerSystem(info: BookInfo, style: string, styleTokens: number): string {
  return [
    `You are the novelist writing "${info.title}", a ${info.genre} book${info.audience ? ` for ${info.audience}` : ''}. Point of view: ${info.pov}. Tense: ${info.tense}.`,
    ...WRITE_RULES.map((r) => `- ${r}`),
    style.trim() ? `\nThe book's style guide and a sample page. Copy this voice, not your own habits:\n${cut(style.trim(), styleTokens)}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * Builds the messages for writing one scene in `budget` tokens (the context minus room for the scene).
 * Parts that don't fit are left out, least important first, and named in `left`.
 */
export function packScene(book: Book, ch: Chapter, sc: Scene, budget: number, o: { words: number; prevText?: string; avoid?: string[]; lastAct?: boolean; notes?: string }): Briefing {
  const info = book.info()!;
  const rec = book.record();
  const parts: { name: string; tokens: number }[] = [];
  const left: string[] = [];
  const system = writerSystem(info, book.style(), Math.min(1100, Math.floor(budget * 0.22)));
  let used = tokensOf(system) + 40;
  parts.push({ name: 'style', tokens: tokensOf(system) });

  const beats = [
    `Write chapter ${ch.n} ("${ch.title}"), scene ${sc.n} of ${ch.scenes.length}: "${sc.title}".`,
    ch.summary ? `What this chapter does: ${ch.summary}` : '',
    sc.pov ? `POV: ${sc.pov}.` : '', sc.place ? `Where: ${sc.place}.` : '', sc.cast.length ? `Who is here: ${sc.cast.join(', ')}.` : '',
    'Beats to cover, in order:', ...sc.beats.map((b) => `- ${b}`),
    o.notes ? `\nNotes for this scene: ${o.notes}` : '',
    '\nWhen you mention someone or something from the cards or the facts, use their exact details (colours, names, which hand, where things are hidden).',
    `Length: about ${o.words} words. Write only the scene's prose.`,
  ].filter(Boolean).join('\n');
  used += tokensOf(beats);
  parts.push({ name: 'beats', tokens: tokensOf(beats) });

  const blocks: { name: string; text: string }[] = [];
  const room = () => budget - used;
  const add = (name: string, text: string, maxShare: number) => {
    if (!text.trim()) return;
    const allow = Math.min(room(), Math.floor(budget * maxShare));
    if (allow < 60) { left.push(name); return; }
    const t = cut(text, allow);
    blocks.push({ name, text: t });
    used += tokensOf(t);
    parts.push({ name, tokens: tokensOf(t) });
    if (t.length < text.length) left.push(`${name} (part)`);
  };

  const cards = sceneCards(book, sc, ch.summary);
  const cardText = cards.map((c) => `### ${c.name} (${c.kind}${c.role ? `, ${c.role}` : ''})${c.aliases.length ? `\nAlso called: ${c.aliases.join(', ')}` : ''}\n${c.body}`).join('\n\n');
  add('cards', cardText ? `The bible cards for who and where (facts you must keep):\n${cardText}` : '', 0.3);
  if (o.prevText?.trim()) add('last page', `The text just before this scene, word for word (continue from it smoothly):\n${lastWords(o.prevText, 380)}`, 0.18);
  const sofar = storySoFar(book, ch.n, sc.n, Math.floor(budget * 0.2));
  add('story so far', sofar ? `The story so far:\n${sofar}` : '', 0.2);

  const castNames = cards.filter((c) => c.kind === 'character').map((c) => c.name);
  const dead = Object.entries(rec.people).filter(([, s]) => s.dead).map(([n, s]) => `${n} (died ${s.dead})`);
  const status = castNames.map((n) => {
    const s = rec.people[n];
    if (!s) return '';
    return `- ${n}: ${[s.where ? `at ${s.where}` : '', s.hurt.length ? `hurt: ${s.hurt.slice(-3).join('; ')}` : '', s.knows.length ? `knows: ${s.knows.slice(-5).join('; ')}` : '', s.changes.length ? `lately: ${s.changes.slice(-2).join('; ')}` : ''].filter(Boolean).join(' · ')}`;
  }).filter((l) => l.replace(/^- [^:]+:\s*$/, ''));
  add('record', [rec.day ? `Time: ${rec.day}` : '', status.length ? `Where things stand:\n${status.join('\n')}` : '', dead.length ? `Dead (must not act or speak, only be remembered): ${dead.join(', ')}` : ''].filter(Boolean).join('\n'), 0.12);

  const facts = factsFor(book, ch, sc);
  add('facts', facts.length ? `Facts from earlier in the book that this scene touches (keep them exactly):\n${facts.join('\n')}` : '', 0.1);

  const open = rec.promises.filter((p) => !p.paid);
  const here = open.filter((p) => sc.pays?.includes(p.id) || o.lastAct);
  add('promises', here.length ? `Set-ups the story made that ${o.lastAct ? 'must be paid off before the end (pay off the ones that fit this scene)' : 'this scene pays off'}:\n${here.map((p) => `- ${p.text} (set up in ${p.set})`).join('\n')}` : '', 0.08);
  add('avoid', o.avoid?.length ? `Don't use these phrases or habits (the book already overuses them): ${o.avoid.slice(0, 15).join('; ')}.` : '', 0.05);

  const user = [...blocks.map((b) => b.text), beats].join('\n\n');
  return { messages: [{ role: 'system', content: system }, { role: 'user', content: user }], tokens: used, parts, left };
}

/** The outline as the planner and checker see it, trimmed to fit. */
export const outlineFor = (book: Book, tokens: number, beats = false) => cut(outlineText(book.outline(), beats), tokens);
