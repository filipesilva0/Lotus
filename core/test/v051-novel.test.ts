// 0.51 Novel mode and long jobs: compaction, Work notes, the book folder, the scene loop with its
// checks and save points, questions, export, and a Work run that writes a book end to end.

import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { compact, messagesTokens, NOTES_HEAD, SHORTENED } from '../src/agent/compact';
import { WorkNotes } from '../src/agent/notes';
import type { WireMsg } from '../src/agent/llm';
import { __clearCapCache } from '../src/agent/llm';
import { Book, lengthWords, parseCard, sceneWordsFor, type BookInfo } from '../src/novel/book';
import { clichesIn, deadActing, distance, sideSlips, fixNames, jsonList, looseJson, nameSlips, repeatedPhrases } from '../src/novel/continuity';
import { packScene } from '../src/novel/pack';
import { addQuestion, checkScene, compareKeys, planChapters, plannedDeathsIn, proseOnly, rewriteScene, sceneWordsOf, UNDO_DEATH, writeBook, type Complete, type Writer } from '../src/novel/writer';
import { answerQuestion, bookCard, bookRewrite, bookSetup, cardGaps, chaptersIn, sceneFromLine, statusText, wordsIn } from '../src/novel/tools';
import { novelFinishCheck, novelMode, novelReplyNote, NOVEL_TOOLS } from '../src/novel/mode';
import { bookText, exportBook, toEpub, toPdf, wrap } from '../src/novel/export';
import { openDb } from '../src/db';
import { kvApply } from '../src/kv';
import { AgentService } from '../src/agent/service';
import type { ToolCtx } from '../src/agent/types';
import { fakeOllama, last } from './fakes';

const dirs: string[] = [];
const stops: (() => void)[] = [];
const tmp = (tag: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `lotus-novel-${tag}-`))); dirs.push(d); return d; };
afterAll(() => { stops.forEach((s) => s()); dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }); });

describe('long jobs keep their memory', () => {
  const turn = (i: number, big = 4000): WireMsg[] => [
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'files_write', arguments: { path: `f${i}.js`, content: 'x'.repeat(big) } } }] },
    { role: 'tool', tool_name: 'files_write', content: `Saved f${i}.js\n${'detail '.repeat(300)}` },
  ];
  test('old results are shortened first, then old turns are folded into notes; roles still alternate', () => {
    const ms: WireMsg[] = [{ role: 'system', content: 'You are Lotus.' }, { role: 'user', content: 'Build the app' }, ...Array.from({ length: 10 }, (_, i) => turn(i)).flat()];
    const before = messagesTokens(ms);
    const small = compact(ms, Math.floor(before * 0.6));
    expect(small.changed).toBe(true);
    expect(small.shortened).toBeGreaterThan(0);
    expect(small.tokens).toBeLessThan(before);
    expect(small.messages.some((m) => m.content.endsWith(SHORTENED))).toBe(true);
    const tiny = compact(ms, 1500);
    expect(tiny.folded).toBeGreaterThan(0);
    const u = tiny.messages[1];
    expect(u.content.startsWith('Build the app')).toBe(true);
    expect(u.content).toContain(NOTES_HEAD);
    expect(u.content).toContain('files_write(path=f0.js');
    expect(u.content).toContain('→ Saved f0.js');
    // The newest turns are kept word for word, and a tool message always follows its call.
    expect(tiny.messages[tiny.messages.length - 1]).toEqual(ms[ms.length - 1]);
    for (let i = 2; i < tiny.messages.length; i++) if (tiny.messages[i].role === 'tool') expect(tiny.messages[i - 1].role === 'assistant' || tiny.messages[i - 1].role === 'tool').toBe(true);
    expect(tiny.messages[2].role).toBe('assistant');
    // Folding again adds to the same notes.
    const again = compact([...tiny.messages, ...turn(11), ...turn(12)], 1500);
    expect(again.messages[1].content.split(NOTES_HEAD).length).toBe(2);
    // Nothing changes when it fits.
    expect(compact(ms, before + 10).changed).toBe(false);
  });

  test('a new request in the middle is never folded away', () => {
    const ms: WireMsg[] = [{ role: 'system', content: 's' }, { role: 'user', content: 'first' }, ...turn(1), { role: 'assistant', content: 'done' }, { role: 'user', content: 'second request' }, ...turn(2), ...turn(3), ...turn(4), ...turn(5)];
    const c = compact(ms, 800, 4);
    expect(c.messages.some((m) => m.content === 'second request')).toBe(true);
  });

  test('Work notes: what each request did, cut-off runs, capped', () => {
    const n = new WorkNotes(tmp('notes'));
    n.start('r1', 'Make a landing page');
    n.step('r1', 'Writing an artifact: Saved landing.html', 'landing.html');
    n.end('r1', 'done', 'Made the landing page.');
    n.start('r2', 'Add a pricing section');
    n.step('r2', 'Reading an artifact: landing.html');
    const p = n.prompt();
    expect(p).toContain('Make a landing page');
    expect(p).toContain('Files changed: landing.html');
    expect(p).toContain('CUT OFF');
    expect(p).toContain('keep going');
    expect(n.prompt(3500, 'r2')).not.toContain('pricing');
    for (let i = 0; i < 60; i++) n.step('r2', `step ${i}`);
    expect(n.runs().find((r) => r.id === 'r2')!.steps.length).toBeLessThanOrEqual(41);
    expect(new WorkNotes(tmp('none')).prompt()).toBe('');
  });
});

describe('the book folder', () => {
  test('cards parse and round-trip; lookups by name, alias and first name', () => {
    const c = parseCard('# Mara Voss\nRole: protagonist\nAliases: the Lamplighter, Mar\n\nLooks: grey eyes, a scar on her left palm.\nWants: to find her brother.', 'character', 'x.md');
    expect(c).toMatchObject({ name: 'Mara Voss', role: 'protagonist', aliases: ['the Lamplighter', 'Mar'] });
    expect(c.body).toContain('grey eyes');
    const book = new Book(tmp('b'));
    book.setInfo(info());
    book.saveCard({ kind: 'character', name: 'Mara Voss', aliases: ['Mar'], role: 'protagonist', body: 'Looks: grey eyes.' });
    expect(book.card('mar')?.name).toBe('Mara Voss');
    expect(book.card('Mara')?.name).toBe('Mara Voss');
    expect(book.card('MARA VOSS')?.file).toBe('bible/characters/mara-voss.md');
    book.saveCard({ kind: 'place', name: 'Mara Voss', aliases: [], body: 'now a ship' });
    expect(book.cards('character').length).toBe(0);
    expect(book.cards('place').length).toBe(1);
  });

  test('lengths, scene sizes by PC, and card gaps', () => {
    expect(lengthWords('novella')).toBe(30000);
    expect(lengthWords('60000')).toBe(60000);
    expect(lengthWords('90k words')).toBe(90000);
    expect(lengthWords('short story')).toBe(6000);
    expect(sceneWordsFor(8192)).toBe(800);
    expect(sceneWordsFor(32768)).toBe(1500);
    expect(sceneWordsFor(65536)).toBe(2000);
    expect(cardGaps('character', 'protagonist', 'Wants: x. Needs: y.').join(' ')).toContain('flaw');
    expect(cardGaps('character', 'minor', '')).toEqual([]);
    expect(cardGaps('rule', '', 'Magic lets you heal.').join(' ')).toContain('cost');
    expect(cardGaps('rule', '', 'Healing costs a year of your life.')).toEqual([]);
    expect(sceneFromLine('The ferry | Mara | the harbour | Mara, Ion | she boards; he follows', 1)).toMatchObject({ title: 'The ferry', pov: 'Mara', place: 'the harbour', cast: ['Mara', 'Ion'], beats: ['she boards', 'he follows'] });
  });

  test('book.card pushes back on a flat main character', async () => {
    const w = tmp('card');
    new Book(w).setInfo(info());
    const r = await bookCard.run({ kind: 'character', name: 'Ion', role: 'main', details: 'Looks: tall.' }, { workDir: w } as ToolCtx);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('Still missing');
    expect(r.text).toContain('flaw');
  });
});

describe('continuity checks in code', () => {
  const cards = [{ name: 'Mara Voss', aliases: ['Mar'], kind: 'character' as const }, { name: 'Ion Petrescu', aliases: [], kind: 'character' as const }, { name: 'Saltmarsh', aliases: [], kind: 'place' as const }];
  test('misspelled names are found and fixed; real words and new names are left alone', () => {
    expect(distance('mara', 'mraa')).toBe(1);
    const text = "Mraa looked at Ion. Petrescru shrugged. The Captain came in. Saltmarsh was quiet. Mraa's coat was wet. Then Daria arrived.";
    const slips = nameSlips(text, cards);
    expect(slips.map((s) => [s.wrong, s.right])).toEqual(expect.arrayContaining([['Mraa', 'Mara'], ['Petrescru', 'Petrescu']]));
    expect(slips.some((s) => s.wrong === 'Daria' || s.wrong === 'Captain' || s.wrong === 'Then')).toBe(false);
    const fixed = fixNames(text, slips);
    expect(fixed).toContain("Mara's coat");
    expect(fixed).not.toContain('Mraa');
  });

  test('a dead character who speaks or acts is found, unless the scene is a memory', () => {
    const t = 'Rain fell. "Leave it," Ion said. Mara turned away. She remembered how Ion laughed at the sea.';
    expect(deadActing(t, ['Ion Petrescu']).map((x) => x.sentence)).toEqual(['"Leave it," Ion said.']);
    // A grave visit doesn't let the dead talk; a scene planned as a memory does.
    expect(deadActing(t, ['Ion Petrescu'], 'Mara visits his grave').length).toBe(1);
    expect(deadActing(t, ['Ion Petrescu'], 'Flashback to the summer before he drowned')).toEqual([]);
    expect(deadActing(t, [])).toEqual([]);
  });

  test('the repetition finder and stock phrases', () => {
    const habit = 'her heart hammered against her ribs';
    const texts = [`A. ${habit}. B.`, `C ${habit} D`, `E ${habit}`, 'The door opened slowly.', 'The door opened again.'];
    const r = repeatedPhrases(texts);
    expect(r.some((p) => habit.includes(p))).toBe(true);
    expect(r.join(' | ')).toContain('starting a scene with "the door opened"');
    expect(clichesIn("She let out a breath she didn't know she was holding. A testament to her will.").length).toBeGreaterThanOrEqual(2);
  });

  test('JSON from a model, read leniently', () => {
    expect(looseJson<{ a: number }>('Sure! ```json\n{"a": 1,}\n```')).toEqual({ a: 1 });
    expect(looseJson<number[]>('<think>hmm {x}</think>[1,2]')).toEqual([1, 2]);
    expect(looseJson('no json here')).toBeNull();
    // Small models wrap the list or send one item (0.51 PC test: chapter 3 crashed on {"scenes":[...]}).
    expect(jsonList<{ t: number }>('{"scenes":[{"t":1},{"t":2}]}')).toEqual([{ t: 1 }, { t: 2 }]);
    expect(jsonList<{ t: number }>('{"chapter":3,"plan":{"scenes":[{"t":1}]}}')).toEqual([{ t: 1 }]);
    expect(jsonList<{ title: string }>('{"title":"One"}')).toEqual([{ title: 'One' }]);
    expect(jsonList('["a", 2]')).toEqual([]);
    expect(jsonList('nothing')).toEqual([]);
    // Cut off by the length limit: the whole items are kept.
    expect(jsonList<{ t: number; b: string[] }>('[{"t":1,"b":["x"]},{"t":2,"b":["y"]},{"t":3,"b":["unfini')).toEqual([{ t: 1, b: ['x'] }, { t: 2, b: ['y'] }]);
    expect(jsonList<{ t: number }>('{"scenes":[{"t":1},{"t":2,"note":"cut')).toEqual([{ t: 1 }]);
    expect(chaptersIn('A fantasy novella, about 9,000 words, in 6 chapters')).toBe(6);
    expect(chaptersIn('twelve chapters')).toBe(12);
    // A mark the bible puts on one side, written on the other (0.51 PC test).
    const cards = [{ name: 'Mara', body: 'Looks: grey eyes, a thin white scar across her LEFT palm.' }];
    expect(sideSlips('Then the old scar on her right hand began to throb.', cards)).toEqual([{ wrong: 'scar on her right hand', right: 'scar on her left hand' }]);
    expect(sideSlips('Her right palm\'s scar ached.', cards).length).toBe(1);
    expect(sideSlips("Mara's right palm itched where her scar lived, a thin line of white.", cards)).toEqual([{ wrong: 'right palm itched where her scar', right: 'left palm itched where her scar' }]);
    expect(sideSlips('Her left hand trembled, the scar burning, but her right hand held the lantern.', cards)).toEqual([]);
    expect(chaptersIn('a novella')).toBeUndefined();
    // A number wins over the kind (Gemma passed "novella" for a 9,000-word book and wrote 25,000).
    expect(lengthWords('novella, about 9,000 words')).toBe(9000);
    expect(lengthWords('novella')).toBe(30000);
    expect(lengthWords('12,5k')).toBe(12500);
    expect(wordsIn('Write this fantasy novella for me, about 9,000 words, in 6 chapters')).toBe(9000);
    expect(wordsIn('a 60k-word thriller')).toBe(60000);
    expect(wordsIn('no length here')).toBeUndefined();
    expect(proseOnly('Here is the scene:\n\n# Chapter 1\n\nThe sea was grey.\n\n(Word count: 512)')).toBe('The sea was grey.');
    expect(compareKeys('3.10', '3.2')).toBeGreaterThan(0);
    expect(compareKeys('2.9', '3.1')).toBeLessThan(0);
  });
});

function info(o: Partial<BookInfo> = {}): BookInfo {
  return { title: 'The Lamplighter', genre: 'fantasy', premise: 'Mara, a lamplighter in a drowned city, searches for her brother Ion.', words: 4000, pov: 'third person, Mara', tense: 'past', ask: 'big', pace: 'book', created: 1, ...o };
}

/** A scripted novelist: answers each kind of request the writer makes. */
function novelist(o: { slip?: boolean; killIon?: boolean; wrapped?: boolean; killIonAlways?: boolean; falseDeath?: boolean; plan?: number[]; lineScenes?: boolean; ghost?: boolean; earlyTeodor?: boolean; junkDeaths?: boolean } = {}) {
  const calls: { kind: string; user: string }[] = [];
  let scene = 0;
  let plans = 0;
  const complete: Complete = async (ms) => {
    const sys = ms[0].content, user = last(ms, 'user')?.content ?? '';
    const kind = /plans novels/.test(sys) ? 'chapters' : /plans scenes/.test(sys) ? 'scenes' : /novelist writing/.test(sys) ? 'write' : /continuity editor/.test(sys) ? 'check' : /continuity record/.test(sys) ? 'record' : /demanding fiction editor/.test(sys) ? 'review' : 'summary';
    calls.push({ kind, user });
    // `wrapped`: how small models answer: the list inside an object, and once nothing readable at all.
    if (o.wrapped && kind === 'scenes' && plans++ === 0) return 'Sure, I will plan the scenes now.';
    // `lineScenes`: JSON never comes out right; the plain-line answer does.
    if (o.lineScenes && kind === 'scenes') return /JSON only/.test(sys) ? '[{"title":"Dusk","beats":["Mara li' : '1. Dusk | Mara Voss | Saltmarsh | Mara Voss, Ion Petrescu | Mara lights the lamps; she hears the bell\n2. Night | Mara Voss | the tower | Mara Voss | Mara climbs the tower';
    if (o.wrapped && kind === 'chapters') return JSON.stringify({ chapters: [{ n: 1, title: 'The Drowned Bell', summary: 'Mara finds the bell.' }, { n: 2, title: 'The Ferry', summary: 'Mara crosses.' }] });
    if (o.wrapped && kind === 'scenes') return JSON.stringify({ chapter: 1, scenes: [{ title: 'Dusk', pov: 'Mara Voss', beats: 'Mara lights the lamps; she hears the bell', cast: 'Mara Voss' }] });
    if (o.plan && kind === 'chapters') { const k = o.plan[Math.min(plans++, o.plan.length - 1)]; return JSON.stringify(Array.from({ length: k }, (_, i) => ({ n: i + 1, title: `Part ${i + 1}`, summary: 'Things happen.' }))); }
    if (kind === 'chapters') return JSON.stringify([{ n: 1, title: 'The Drowned Bell', act: 1, summary: 'Mara finds the bell.' }, { n: 2, title: 'The Ferry', act: 3, summary: 'Mara crosses to Saltmarsh.' }]);
    if (kind === 'scenes') return 'Here you go: ' + JSON.stringify([{ title: 'Dusk', pov: 'Mara Voss', place: 'Saltmarsh', cast: ['Mara Voss', 'Ion Petrescu'], beats: ['Mara lights the lamps', 'she hears the bell'], sets: ['the brass key in the blue teapot'] }, { title: 'Night', pov: 'Mara Voss', cast: ['Mara Voss'], beats: ['Mara climbs the tower'] }]);
    if (kind === 'write') {
      scene++;
      const eyes = o.slip && scene === 1 ? 'her green eyes' : 'her grey eyes';
      const name = o.slip && scene === 1 ? 'Mraa' : 'Mara';
      const ghost = o.ghost && !/must not appear/.test(user) ? ' Teodor nodded slowly by the door.' : '';
      const early = o.earlyTeodor && !/Teodor[^.]*must NOT die|Teodor is alive/.test(user) ? ' Old Teodor died in the water.' : '';
      const death = (o.killIon && scene === 1) || (o.killIonAlways && !/they live/.test(user)) ? ' Ion Petrescu died in the water.' : '';
      return `${name} lifted the pole and lit the lamp. The light caught ${eyes}.${death}${ghost}${early}\n\nShe walked on through Saltmarsh, counting the bells. ${'The water whispered under the boards. '.repeat(130)}`;
    }
    if (kind === 'check') return user.includes('green eyes') ? JSON.stringify({ problems: [{ problem: 'eye colour', quote: 'her green eyes', fix: 'her grey eyes' }] }) : '{"problems": []}';
    if (kind === 'record') return JSON.stringify({ summary: `Mara lights the lamps (${scene}).`, facts: ['the bell rings at dusk'], new_people: scene === 1 ? [{ name: 'Old Teodor', about: 'the bell-keeper' }] : [], deaths: o.junkDeaths ? ["Mara's parents (implied)", 'A young lamplighter who died trying to save his family (mentioned only)', "Teodor's blood was spilled"] : o.earlyTeodor && user.includes('Old Teodor died') ? ['Old Teodor'] : o.falseDeath || ((o.killIon || o.killIonAlways) && user.includes('Ion Petrescu died')) ? ['Ion Petrescu'] : [], where: { 'Mara Voss': 'Saltmarsh' }, learned: [{ name: 'Mara Voss', fact: 'the bell still rings' }], time: `day ${scene}`, promises_set: [], promises_paid: [] });
    if (kind === 'review') return '{"pacing": 8, "dialogue": 7, "outline": 8, "weakest": 2, "notes": "more tension"}';
    return 'Mara crossed the city and found the bell still ringing.';
  };
  return { complete, calls };
}

function newBook(tag: string, o: Partial<BookInfo> = {}) {
  const work = tmp(tag);
  const book = new Book(work);
  book.setInfo(info(o));
  book.setStyle('# Style guide\n\nSpare, wet, cold. Short sentences.\n\n# Sample page\n\nThe rain had a voice in Saltmarsh.');
  book.saveCard({ kind: 'character', name: 'Mara Voss', aliases: ['Mar'], role: 'protagonist', body: 'Looks: grey eyes, scar on her left palm.\nWants: to find Ion.' });
  book.saveCard({ kind: 'character', name: 'Ion Petrescu', aliases: [], role: 'main', body: 'Mara\'s brother. Looks: red hair.' });
  book.saveCard({ kind: 'place', name: 'Saltmarsh', aliases: [], body: 'A drowned city of canals.' });
  book.saveCard({ kind: 'rule', name: 'Lamplight', aliases: [], body: 'Lamps keep the drowned away; each costs a drop of the lighter\'s blood.' });
  book.fingerprint([], true);
  return { work, book };
}

const writerOf = (book: Book, complete: Complete, ctx = 8192, signal = new AbortController().signal): Writer => ({ book, complete, ctx, signal, progress: () => undefined, model: 'fake' });

describe('the scene briefing', () => {
  test("brings back a detail from an earlier chapter's plan that the prose summaries dropped", async () => {
    const { book } = newBook('plan-facts');
    await planChapters(writerOf(book, novelist().complete));
    const o = book.outline();
    o.chapters[0].summary = "Old Teodor gives Mara a brass key that opens the tower's lower door, and she hides it in the blue teapot in her lodging, telling no one.";
    o.chapters[1].scenes = [{ n: 1, title: 'The Lower Door', pov: 'Mara Voss', cast: ['Mara Voss'], beats: ['Mara fetches the key from where she hid it', 'she opens the lower door'] }];
    book.setOutline(o);
    const ch = book.outline().chapters[1];
    expect(packScene(book, ch, ch.scenes[0], 6000, { words: 800 }).messages[1].content).toContain('blue teapot');
  });

  test("brings back a detail from the author's brief that the model's own outline dropped", async () => {
    const { book } = newBook('brief-facts');
    book.setBrief('Chapters:\n2. The Bell Tower: Old Teodor gives Mara a brass key that opens the lower door, and she hides it in the blue teapot in her lodging.\n5. The Lower Door: Mara fetches the key from where she hid it and opens the lower door.');
    const n = novelist();
    await planChapters(writerOf(book, n.complete));
    expect(n.calls.find((c) => c.kind === 'chapters')!.user).toContain('blue teapot');
    const o = book.outline();
    o.chapters[1].scenes = [{ n: 1, title: 'Below', pov: 'Mara Voss', cast: ['Mara Voss'], beats: ['Mara fetches the key', 'she opens the lower door'] }];
    book.setOutline(o);
    const ch = book.outline().chapters[1];
    expect(packScene(book, ch, ch.scenes[0], 6000, { words: 800 }).messages[1].content).toContain('blue teapot');
  });

  test('a death the plan names is recorded when its chapter is written, and the dead are caught acting', () => {
    const { book } = newBook('planned-death');
    book.saveCard({ kind: 'character', name: 'Old Teodor', aliases: [], role: 'supporting', body: 'Bell-keeper. He dies in chapter 3.' });
    const ch = { n: 2, title: 'The Drowned Night', summary: 'The spirits rise; Old Teodor dies holding the bell rope so Mara can escape.', scenes: [] };
    expect(plannedDeathsIn(book, ch)).toEqual(['Old Teodor']);
    expect(plannedDeathsIn(book, { ...ch, n: 3, summary: 'Mara mourns.' })).toEqual(['Old Teodor']);
    expect(plannedDeathsIn(book, { ...ch, n: 4, summary: 'Mara walks the canals.' })).toEqual([]);
    // Standing near "death" doesn't kill Mara or Ion (0.51 PC test).
    expect(plannedDeathsIn(book, { ...ch, n: 5, summary: "Mara watches Old Teodor's death from the tower; Ion hears of the death of the bell-keeper." })).toEqual(['Old Teodor']);
    expect(plannedDeathsIn(book, { ...ch, n: 5, summary: 'Mara and Ion escape as the spirits rise; Teodor finally dies.' })).toEqual(['Old Teodor']);
    expect(deadActing('"No," Teodor said, tapping his cane.', ['Old Teodor']).length).toBe(1);
    expect(deadActing('"You are too close to the edge," Teodor said.', ['Old Teodor'], 'The spirits rise again; Mara mourns Teodor at his grave').length).toBe(1);
    expect(deadActing('"Hold the rope," Teodor said.', ['Old Teodor'], 'Flashback: Mara remembers the night of the flood').length).toBe(0);
  });

  test('brings back facts planted chapters ago when the scene touches them', async () => {
    const { book } = newBook('facts');
    await planChapters(writerOf(book, novelist().complete));
    const rec = book.record();
    rec.facts.push({ text: 'Mara hid the brass key in the blue teapot in her lodging', at: 'chapter 2, scene 1' }, { text: 'The canals freeze in winter', at: 'chapter 1, scene 1' }, { text: 'Mara crossed on the ferry Grey Gull', at: 'chapter 1, scene 1' });
    book.setRecord(rec);
    const o = book.outline();
    o.chapters[1].scenes = [{ n: 1, title: 'The Lower Door', pov: 'Mara Voss', cast: ['Mara Voss'], beats: ['Mara fetches the key from where she hid it', 'she opens the door'] }];
    book.setOutline(o);
    const ch = book.outline().chapters[1];
    const b = packScene(book, ch, ch.scenes[0], 6000, { words: 800 });
    expect(b.messages[1].content).toContain('blue teapot');
    expect(b.messages[1].content).not.toContain('canals freeze');
    expect(b.parts.map((p) => p.name)).toContain('facts');
    // A card the scene's words point at comes along: "the same ferry" → the captain who runs the Grey Gull.
    book.saveCard({ kind: 'character', name: 'Ilse Dorn', aliases: [], role: 'supporting', body: 'Captain of the ferry Grey Gull.' });
    o.chapters[1].scenes = [{ n: 1, title: 'The Crossing', pov: 'Mara Voss', cast: ['Mara Voss'], beats: ['Mara leaves on the same ferry she arrived on'] }];
    book.setOutline(o);
    const ch2 = book.outline().chapters[1];
    expect(packScene(book, ch2, ch2.scenes[0], 6000, { words: 800 }).messages[1].content).toContain('Grey Gull');
  });

  test('always has the voice and the beats; a small PC gets a smaller briefing, never a broken one', async () => {
    const { book } = newBook('pack');
    await planChapters(writerOf(book, novelist().complete));
    const o = book.outline();
    o.chapters[0].scenes = [{ n: 1, title: 'Dusk', pov: 'Mara Voss', place: 'Saltmarsh', cast: ['Mara Voss', 'Ion Petrescu'], beats: ['Mara lights the lamps'] }];
    book.setOutline(o);
    const ch = book.outline().chapters[0], sc = ch.scenes[0];
    const big = packScene(book, ch, sc, 6000, { words: 800, prevText: 'Before. '.repeat(600) });
    const small = packScene(book, ch, sc, 700, { words: 800, prevText: 'Before. '.repeat(600) });
    for (const b of [big, small]) {
      expect(b.messages[0].content).toContain('Copy this voice');
      expect(b.messages[0].content).toContain('Spare, wet, cold');
      expect(b.messages[1].content).toContain('Mara lights the lamps');
    }
    expect(big.messages[1].content).toContain('grey eyes');
    expect(big.messages[1].content).toContain('Lamplight');
    expect(big.messages[1].content).toContain('word for word');
    expect(small.tokens).toBeLessThan(big.tokens);
    expect(small.left.length).toBeGreaterThan(0);
  });
});

describe('the scene loop', () => {
  test('reads plans a small model wraps in an object, and asks again when it can\'t read one', async () => {
    const { book } = newBook('wrapped');
    const n = novelist({ wrapped: true });
    const r = await writeBook(writerOf(book, n.complete), 'end');
    expect(r.stop).toBe('The book is finished.');
    expect(r.scenes.map((s) => s.key)).toEqual(['1.1', '2.1']);
    expect(n.calls.filter((c) => c.kind === 'scenes').length).toBe(4);
    expect(book.outline().chapters[0].scenes[0]).toMatchObject({ title: 'Dusk', beats: ['Mara lights the lamps', 'she hears the bell'], cast: ['Mara Voss'] });
  });

  test('plans, writes, fixes slips, records, saves every scene, reviews chapters, and finishes the book', async () => {
    const { book } = newBook('loop');
    const n = novelist({ slip: true });
    const r = await writeBook(writerOf(book, n.complete), 'end');
    expect(r.stop).toBe('The book is finished.');
    expect(r.scenes.map((s) => s.key)).toEqual(['1.1', '1.2', '2.1', '2.2']);
    const first = book.scene(1, 1)!;
    // The name slip was fixed by code, the eye colour by the model's check.
    expect(first).toContain('Mara lifted');
    expect(first).toContain('grey eyes');
    expect(first).not.toContain('green');
    expect(r.scenes[0].fixed.join(' ')).toContain('"Mraa" → "Mara"');
    // The record, summaries and the new person's card.
    const rec = book.record();
    expect(rec.day).toBe('day 4');
    expect(rec.people['Mara Voss'].where).toBe('Saltmarsh');
    expect(rec.promises[0]).toMatchObject({ text: 'the brass key in the blue teapot' });
    expect(book.card('Old Teodor')?.role).toContain('minor');
    expect(book.summaries().chapters['1']).toContain('bell');
    expect(book.progress().reviews['1'].score).toBe(7);
    expect(book.info()!.writing).toMatchObject({ sceneWords: 800, temperature: 0.8, model: 'fake' });
    expect(book.edits()).toEqual({ scenes: [], cards: [] });
    // Each kind of pass ran; the writer's briefing carried the cards.
    expect(n.calls.filter((c) => c.kind === 'write').length).toBe(4);
    expect(n.calls.find((c) => c.kind === 'write')!.user).toContain('grey eyes');
    expect(statusText(book)).toContain('Every planned scene is written');
  });

  test('Stop loses at most the scene in progress; the next run carries on from the next scene', async () => {
    const { book } = newBook('resume');
    const n = novelist();
    const ctrl = new AbortController();
    let writes = 0;
    const stopping: Complete = async (ms, o) => { if (/novelist writing/.test(ms[0].content) && ++writes === 2) ctrl.abort(); return n.complete(ms, o); };
    await expect(writeBook(writerOf(book, stopping, 8192, ctrl.signal), 'end')).rejects.toThrow();
    expect(book.progress().done).toEqual(['1.1']);
    const r = await writeBook(writerOf(book, n.complete), 'end');
    expect(r.scenes[0].key).toBe('1.2');
    expect(book.progress().done).toEqual(['1.1', '1.2', '2.1', '2.2']);
  });

  test('pace and questions: stop after a chapter, hold before a scene, carry on with a recommendation', async () => {
    const { book } = newBook('pace', { pace: 'chapter' });
    const n = novelist();
    const r1 = await writeBook(writerOf(book, n.complete), 'end');
    expect(r1.stop).toContain('Chapter 1 is written');
    const info2 = book.info()!; info2.pace = 'book'; book.setInfo(info2);
    addQuestion(book, { question: 'Should Ion return?', options: ['Yes', 'No'], recommended: 'Yes', big: true, holds: '2.2' });
    addQuestion(book, { question: 'Name the ferry?', options: ['Grey Gull', 'Saint Elm'], recommended: 'Grey Gull', big: false });
    const r2 = await writeBook(writerOf(book, n.complete), 'end');
    expect(r2.stop).toContain('Waiting for your answer before chapter 2, scene 2');
    expect(book.progress().done).toEqual(['1.1', '1.2', '2.1']);
    const qs = book.questions();
    expect(qs.find((q) => q.question.startsWith('Name'))).toMatchObject({ status: 'assumed', answer: 'Grey Gull', writtenOn: ['2.1'] });
    // The writer was told the guess.
    expect(n.calls.filter((c) => c.kind === 'write').pop()!.user).toContain('Grey Gull');
    answerQuestion(book, qs.find((q) => q.holds)!.id, 'No');
    const changed = answerQuestion(book, qs.find((q) => q.question.startsWith('Name'))!.id, 'Saint Elm')!;
    expect(changed.redo).toBe(true);
    expect(statusText(book)).toContain('answered differently');
    const r3 = await writeBook(writerOf(book, n.complete), 'end');
    expect(r3.stop).toBe('The book is finished.');
  });

  test("a main character's unplanned death is rewritten once, then asked about", async () => {
    const { book } = newBook('death');
    const n = novelist({ killIon: true });
    const r = await writeBook(writerOf(book, n.complete), 'scene');
    // The scripted model kills Ion only in its first draft; the rewrite keeps him alive.
    expect(n.calls.filter((c) => c.kind === 'write').length).toBe(2);
    expect(n.calls.filter((c) => c.kind === 'write')[1].user).toContain('must NOT die');
    expect(book.scene(1, 1)).not.toContain('died');
    expect(r.scenes[0].held).toBeUndefined();
    expect(book.record().people['Ion Petrescu']?.dead).toBeUndefined();
  });

  test('scene plans come as plain lines when JSON keeps failing', async () => {
    const { book } = newBook('line-scenes');
    const r = await writeBook(writerOf(book, novelist({ lineScenes: true }).complete), 'scene');
    expect(r.scenes.length).toBe(1);
    expect(book.outline().chapters[0].scenes.map((x) => x.title)).toEqual(['Dusk', 'Night']);
    expect(book.outline().chapters[0].scenes[0]).toMatchObject({ pov: 'Mara Voss', place: 'Saltmarsh', cast: ['Mara Voss', 'Ion Petrescu'], beats: ['Mara lights the lamps', 'she hears the bell'] });
  });

  test('a run that ends without writing the book is sent back once more', () => {
    const work = tmp('finish');
    const done = (tool: string) => ({ tool, status: 'done' });
    // No book, and the model says it finished: text in the chat isn't a book.
    expect(novelFinishCheck(work, [], 'I have finished writing the novella.')).toContain('book.setup');
    expect(novelFinishCheck(work, [], 'What genre would you like?')).toBeNull();
    const book = new Book(work);
    book.setInfo(info({ chapters: 6 }));
    // Set up and planned, never written.
    expect(novelFinishCheck(work, [done('book.setup'), done('book.outline')], 'The outline is ready.')).toContain('book.write');
    expect(novelFinishCheck(work, [done('book.write')], 'Wrote chapter 1.')).toBeNull();
    // Claims with no step behind them get the real numbers, even as a question (0.51 PC test).
    expect(novelFinishCheck(work, [], 'Chapter 2 complete. Mara hides the key. Keep going?')).toContain('of');
    expect(novelFinishCheck(work, [], 'The book is finished. 9,000 words written across 6 chapters.')).toContain("don't say chapters are written");
    expect(novelReplyNote(work, 'The book is already complete.')).toContain('keep going');
    expect(novelReplyNote(work, 'Here is the plan.')).toBeNull();
    expect(novelReplyNote(work, 'Chapter 2 is complete.', [done('book.write')])).toBeNull();
    expect(novelReplyNote(work, 'I will now use the `book.write` tool to write Chapter 3. **Chapter 3 written and saved.**')).toContain('keep going');
    expect(novelReplyNote(work, 'I have completed writing all six chapters.')).toContain('keep going');
    expect(novelReplyNote(work, 'Chapter 3 has been written. Old Teodor dies holding the bell rope.')).toContain('keep going');
    expect(novelFinishCheck(work, [], 'Shall I start writing?')).toBeNull();
    expect(novelFinishCheck(work, [], `**Chapter 1: The Grey Gull**\n\n${'Mara rowed on. '.repeat(120)}\n\nShall I continue?`)).toContain('not saved');
  });

  test("book.setup takes the length and chapters from the user's words when the model leaves them out", async () => {
    const work = tmp('setup-user');
    const ctx = { workDir: work, userText: 'Write this fantasy novella for me, about 9,000 words, in 6 chapters.' } as unknown as ToolCtx;
    await bookSetup.run({ title: 'The Lamplighter', genre: 'fantasy', premise: 'Mara searches for Ion.', length: 'novella' }, ctx);
    expect(new Book(work).info()).toMatchObject({ words: 9000, chapters: 6 });
    expect(new Book(work).brief()).toContain('about 9,000 words');
  });

  test('once writing started, a reply that tells later chapters without writing them is sent back', async () => {
    const { book, work } = newBook('ahead');
    await writeBook(writerOf(book, novelist().complete), 'scene');
    const told = `Chapter 2: ${'Mara crossed the water and the bell rang for the drowned. '.repeat(6)}`;
    expect(novelFinishCheck(work, [], told)).toContain('planned scenes written');
    expect(novelFinishCheck(work, [], 'Here is chapter 1 again, as you asked.') ?? '').not.toContain('planned scenes written');
  });

  test('the chapter count the user asked for wins over the length', async () => {
    const { book } = newBook('six', { words: 9000, chapters: 6 });
    const n = novelist({ plan: [6] });
    const got = await planChapters(writerOf(book, n.complete));
    expect(got.length).toBe(6);
    expect(n.calls.find((c) => c.kind === 'chapters')!.user).toContain('exactly 6 chapters');
  });

  test('a scene where a dead man still acts after the fix is written again', async () => {
    const { book } = newBook('ghost');
    book.saveCard({ kind: 'character', name: 'Old Teodor', aliases: [], role: 'supporting', body: 'Bell-keeper.' });
    const rec = book.record();
    rec.people['Old Teodor'] = { knows: [], hurt: [], changes: [], dead: 'chapter 0, scene 1' };
    book.setRecord(rec);
    const n = novelist({ ghost: true });
    const r = await writeBook(writerOf(book, n.complete), 'scene');
    expect(n.calls.filter((c) => c.kind === 'write').some((c) => c.user.includes('Old Teodor is dead. They must not appear'))).toBe(true);
    expect(book.scene(1, 1)).not.toContain('Teodor nodded');
    // A model that keeps the ghost: the sentence is taken out by code.
    const { book: b2 } = newBook('ghost-stays');
    b2.saveCard({ kind: 'character', name: 'Old Teodor', aliases: [], role: 'supporting', body: 'Bell-keeper.' });
    const rec2 = b2.record();
    rec2.people['Old Teodor'] = { knows: [], hurt: [], changes: [], dead: 'chapter 0, scene 1' };
    b2.setRecord(rec2);
    const stubborn: Complete = async (ms, o) => { const out = await novelist().complete(ms, o); return /novelist writing/.test(ms[0].content) ? `${out} Teodor nodded slowly by the door. The bell rang.` : out; };
    const r2 = await writeBook(writerOf(b2, stubborn), 'scene');
    expect(b2.scene(1, 1)).not.toContain('Teodor nodded');
    expect(b2.scene(1, 1)).toContain('The bell rang.');
    expect(r2.scenes[0].fixed.join(' ')).toContain('took out');
    expect(r.scenes[0].open.join(' ')).not.toContain('is dead but acts');
  });

  test('book.rewrite stops after three rewrites of one scene in an hour', async () => {
    const { book, work } = newBook('rewrite-cap');
    const n = novelist();
    await writeBook(writerOf(book, n.complete), 'scene');
    const ctx = { workDir: work, complete: n.complete, contextTokens: 8192, model: 'fake', signal: new AbortController().signal, progress: () => {} } as unknown as ToolCtx;
    for (let i = 0; i < 3; i++) expect((await bookRewrite.run({ chapter: 1, scene: 1, notes: 'fix the ghost' }, ctx)).ok).toBe(true);
    const r = await bookRewrite.run({ chapter: 1, scene: 1, notes: 'fix the ghost' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/book\.write|book\.export/);
    // Then rewrites are paused for the book, any scene; a scene that doesn't exist is refused too.
    expect((await bookRewrite.run({ chapter: 2, scene: 1, notes: 'polish' }, ctx)).summary).toBe('Rewrites paused');
    expect((await bookRewrite.run({ chapter: 2, scene: 1, notes: 'as the user asked: polish' }, ctx)).summary).toBe('No such scene');
  });

  test("a checker's note is never pasted into the prose as a fix", async () => {
    const { book } = newBook('meta-fix');
    await planChapters(writerOf(book, novelist().complete));
    const ch = book.outline().chapters[0];
    const sc = { n: 1, title: 'Dock', pov: 'Mara Voss', cast: ['Mara Voss'], beats: ['Mara boards'] };
    const complete: Complete = async () => JSON.stringify({ problems: [{ problem: 'dead', quote: 'the ferry lurch forward', fix: 'the ferry lurch forward (but Mara is dead before this scene)' }] });
    const r = await checkScene(writerOf(book, complete), ch, sc, 'She let the ferry lurch forward.');
    expect(r.text).toBe('She let the ferry lurch forward.');
  });

  test('someone the plan kills in a later chapter lives until then', async () => {
    const { book } = newBook('early-death');
    book.saveCard({ kind: 'character', name: 'Old Teodor', aliases: [], role: 'supporting', body: 'Bell-keeper.' });
    const n = novelist({ earlyTeodor: true });
    await planChapters(writerOf(book, n.complete));
    const o = book.outline();
    o.chapters[1].summary = 'The spirits rise; Old Teodor dies holding the bell rope.';
    o.chapters[0].scenes = [{ n: 1, title: 'Dusk', pov: 'Mara Voss', cast: ['Mara Voss', 'Old Teodor'], beats: ['Mara meets Teodor at the bell'] }];
    book.setOutline(o);
    await writeBook(writerOf(book, n.complete), 'scene');
    expect(n.calls.find((c) => c.kind === 'write')!.user).toContain('they die only in chapter 2');
    expect(book.scene(1, 1)).not.toContain('Teodor died');
    expect(book.record().people['Old Teodor']?.dead).toBeUndefined();
  });

  test('only names of people who die go into the record', async () => {
    const { book } = newBook('junk-deaths');
    await writeBook(writerOf(book, novelist({ junkDeaths: true }).complete), 'scene');
    expect(Object.entries(book.record().people).filter(([, p]) => p.dead)).toEqual([]);
  });

  test('a death only the record keeper saw (not the prose) is not recorded', async () => {
    const { book } = newBook('false-death');
    await writeBook(writerOf(book, novelist({ falseDeath: true }).complete), 'scene');
    expect(book.record().people['Ion Petrescu']?.dead).toBeUndefined();
    expect(book.questions()).toEqual([]);
  });

  test('an unplanned death that stays holds the book; "no" rewrites the scene and he lives again', async () => {
    const { book } = newBook('death-held');
    const n = novelist({ killIonAlways: true });
    const r = await writeBook(writerOf(book, n.complete), 'end');
    expect(r.stop).toContain('Waiting for your answer before chapter 1, scene 2');
    const q = book.questions()[0];
    expect(q.death).toMatchObject({ key: '1.1', names: ['Ion Petrescu'] });
    expect(book.record().people['Ion Petrescu'].dead).toBe('chapter 1, scene 1');
    answerQuestion(book, q.id, UNDO_DEATH);
    const r2 = await writeBook(writerOf(book, n.complete), 'end');
    expect(n.calls.filter((c) => c.kind === 'write').some((c) => c.user.includes('the author decided they live'))).toBe(true);
    expect(book.scene(1, 1)).not.toContain('died');
    expect(book.record().people['Ion Petrescu'].dead).toBeUndefined();
    expect(book.questions()[0].death?.done).toBe(true);
    expect(r2.stop).toBe('The book is finished.');
  });

  test('rewriting the scene so nobody dies answers the held question', async () => {
    const { book } = newBook('death-rewrite');
    const n = novelist({ killIonAlways: true });
    await writeBook(writerOf(book, n.complete), 'end');
    await rewriteScene(writerOf(book, n.complete), 1, 1, 'Ion lives: they live.');
    expect(book.questions()[0]).toMatchObject({ status: 'answered', answer: UNDO_DEATH });
    expect(book.record().people['Ion Petrescu'].dead).toBeUndefined();
    expect((await writeBook(writerOf(book, n.complete), 'end')).stop).toBe('The book is finished.');
  });

  test('a short chapter plan is asked again, and a far too short one is refused, not saved', async () => {
    const a = newBook('plan-short').book;
    const got = await planChapters(writerOf(a, novelist({ plan: [1, 6] }).complete), { count: 6 });
    expect(got.length).toBe(6);
    const b = newBook('plan-tiny').book;
    await expect(planChapters(writerOf(b, novelist({ plan: [1] }).complete), { count: 6 })).rejects.toThrow('only 1 of 6');
    expect(b.outline().chapters.length).toBe(0);
  });

  test('short books get shorter scenes, so they land near their length', () => {
    const { book } = newBook('scene-length', { words: 9000 });
    book.setOutline({ ...book.outline(), chapters: Array.from({ length: 6 }, (_, i) => ({ n: i + 1, title: `C${i + 1}`, summary: '', scenes: [] })) });
    expect(sceneWordsOf(book, 32768)).toBe(750);
    expect(sceneWordsOf(book, 4096)).toBe(750);
    const big = newBook('scene-length-big', { words: 90000 }).book;
    expect(sceneWordsOf(big, 32768)).toBe(1500);
  });

  test("the user's edits are noticed; later scenes that clash are found and fixed", async () => {
    const { book } = newBook('edits');
    await writeBook(writerOf(book, novelist().complete), 'end');
    book.saveCard({ kind: 'character', name: 'Mara Voss', aliases: ['Mar'], role: 'protagonist', body: 'Looks: brown eyes.' });
    writeFileSync(book.scenePath(1, 2), 'Mara changed her mind.\n');
    expect(book.edits()).toEqual({ scenes: ['1.2'], cards: ['Mara Voss'] });
    const { checkEdits } = await import('../src/novel/writer');
    const fixer: Complete = async (ms) => (/continuity editor/.test(ms[0].content) && last(ms, 'user')!.content.includes('grey eyes') ? '{"problems":[{"problem":"eyes were grey","quote":"her grey eyes","fix":"her brown eyes"}]}' : /continuity editor/.test(ms[0].content) ? '{"problems":[]}' : 'Mara changes her mind.');
    const r = await checkEdits(writerOf(book, fixer), true);
    expect(r.clashes.filter((c) => c.fixed).length).toBeGreaterThanOrEqual(2);
    expect(book.scene(2, 1)).toContain('brown eyes');
    expect(book.summaries().scenes['1.2']).toBe('Mara changes her mind.');
    expect(book.edits()).toEqual({ scenes: [], cards: [] });
  });
});

describe('export', () => {
  test('Word, EPUB, PDF, Markdown', async () => {
    const { work, book } = newBook('export');
    await writeBook(writerOf(book, novelist().complete), 'end');
    const b = bookText(book, 'A. Writer');
    expect(b.chapters).toHaveLength(2);
    const epub = unzipSync(toEpub(b));
    expect(Object.keys(epub)[0]).toBe('mimetype');
    expect(strFromU8(epub.mimetype)).toBe('application/epub+zip');
    expect(strFromU8(epub['OEBPS/content.opf'])).toContain('<dc:title>The Lamplighter</dc:title>');
    expect(strFromU8(epub['OEBPS/ch2.xhtml'])).toContain('The Ferry');
    const pdf = toPdf({ ...b, chapters: [{ n: 1, title: 'Café “Noir” (draft)', paragraphs: [['Ţară — naïve “quotes” (x) \\ back']] }] });
    const s = String.fromCharCode(...pdf);
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s).toContain('/BaseFont /Times-Roman');
    const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xref, xref + 4)).toBe('xref');
    expect(s).toContain('\\(x\\)');
    expect(s).toContain('\\223');
    expect(wrap('one two three four five six', 11, 40).length).toBeGreaterThan(1);
    for (const f of ['docx', 'epub', 'pdf', 'md'] as const) {
      const r = await exportBook(book, work, f);
      expect(existsSync(r.path)).toBe(true);
    }
    expect(readFileSync(join(work, 'the-lamplighter.md'), 'utf8')).toContain('## Chapter 2: The Ferry');
  });
});

describe('Novel mode in Work', () => {
  test('switches on for a book or "write a novel", not for book reports or code', () => {
    const w = tmp('mode');
    expect(novelMode({ workDir: w, said: 'Write a fantasy novel about a lamplighter' })).toBe(true);
    expect(novelMode({ workDir: w, said: 'help me plan my mystery book' })).toBe(true);
    expect(novelMode({ workDir: w, said: 'Write a book report on Dune' })).toBe(false);
    expect(novelMode({ workDir: w, said: 'Write the user stories for the app' })).toBe(false);
    expect(novelMode({ workDir: w, said: 'Make a budget spreadsheet' })).toBe(false);
    expect(novelMode({ workDir: undefined, said: 'Write a novel' })).toBe(false);
    expect(novelMode({ workDir: w, said: 'Write a novel', force: false })).toBe(false);
    new Book(w).setInfo(info());
    expect(novelMode({ workDir: w, said: 'now fix chapter 2' })).toBe(true);
  });

  test('a Work run writes a book end to end with the book tools only', async () => {
    __clearCapCache();
    const n = novelist();
    let agentTurn = 0;
    const ol = fakeOllama((ms, body) => {
      if (!body.tools?.length) return { content: '' };
      agentTurn++;
      if (agentTurn === 1) return { calls: [{ name: 'book_setup', args: { title: 'The Lamplighter', genre: 'fantasy', premise: 'Mara searches for her brother Ion in a drowned city.', length: '4000', ask: 'big' } }] };
      if (agentTurn === 2) return { calls: [{ name: 'book_card', args: { kind: 'character', name: 'Mara Voss', role: 'protagonist', details: 'Looks: grey eyes. Wants: Ion back. Needs: to let go. Wound: the flood. Flaw: stubborn. Voice: curt. Arc: learns to ask for help.' } }, { name: 'book_card', args: { kind: 'character', name: 'Ion Petrescu', role: 'main', details: 'Her brother.' } }] };
      if (agentTurn === 3) return { calls: [{ name: 'book_write', args: { until: 'end' } }] };
      return { content: 'The Lamplighter is written: 2 chapters. Want it as an EPUB?' };
    });
    stops.push(ol.stop);
    // The planner and writer requests (no tools) go to the scripted novelist.
    const realFetch = globalThis.fetch;
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (String(url).endsWith('/api/chat') && body && !body.tools?.length) {
        const text = await n.complete(body.messages, { numPredict: 0 });
        return new Response(`${JSON.stringify({ message: { role: 'assistant', content: text }, done: false })}\n${JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, eval_count: 10, eval_duration: 1e9 })}\n`, { headers: { 'content-type': 'application/x-ndjson' } });
      }
      return realFetch(url, init);
    }) as typeof fetch;
    const db = openDb(tmp('run'));
    kvApply(db, { set: { 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }), 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', contextWindow: 8192 }) }, remove: [] });
    const events: Record<string, unknown>[] = [];
    const studio = tmp('run-s');
    const svc = new AgentService({ db, studio, broadcast: (e) => events.push(e), fetch: fetchFn });
    svc.start({ model: 'fake', prompt: 'Write a short fantasy novel about a lamplighter', workId: 'book1', messages: [{ role: 'system', content: 'You are Lotus.' }, { role: 'user', content: 'Write a short fantasy novel about a lamplighter' }] });
    for (let i = 0; i < 1000 && !events.some((e) => e.kind === 'done' || e.kind === 'error'); i++) await Bun.sleep(10);
    expect(events.find((e) => e.kind === 'error')).toBeUndefined();
    expect(events.some((e) => e.kind === 'novel')).toBe(true);
    const first = ol.requests[0];
    expect(first.messages[0].content).toContain("Lotus's Novel mode");
    const names = (first.tools as { function: { name: string } }[]).map((t) => t.function.name.replace(/_/g, '.'));
    expect(names.every((x) => NOVEL_TOOLS.has(x))).toBe(true);
    expect(names).toContain('book.write');
    expect(names).not.toContain('video.make');
    const book = new Book(svc.workDir('book1')!);
    expect(book.progress().done).toEqual(['1.1', '1.2', '2.1', '2.2']);
    expect(book.card('Ion')?.role).toBe('main');
    // Work's notes kept what the run did; the next request reads them.
    const notes = new WorkNotes(svc.workDir('book1')!).prompt();
    expect(notes).toContain('Writing the book');
    // Other Work runs never get the book tools.
    expect(svc.toolsFor({ workId: 'w2', web: true }).some((t) => t.name.startsWith('book.'))).toBe(false);
  });
});
