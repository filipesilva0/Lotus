// 0.51 Novel mode: the tools Work uses as a story partner and novelist. The model talks with the user
// and fills the book folder (setup, cards, style, outline, questions); Lotus's own code runs the long
// parts (planning, the scene loop, checks, export) so they survive on any model and any PC.

import type { Tool, ToolCtx } from '../agent/types';
import { Book, CARD_KINDS, lengthWords, outlineText, sceneKey, wordCount, type AskLevel, type BookInfo, type CardKind, type Pace, type Question, type Scene } from './book';
import { CRAFT, craftPage } from './craft';
import { EXPORT_FORMATS, exportBook, type ExportFormat } from './export';
import { addQuestion, nextKeyOf, checkEdits, checkScene, compareKeys, minutesLeft, planChapters, planScenes, rewriteScene, writeBook, type Until, type Writer } from './writer';

const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v)).trim();
const list = (v: unknown) => (Array.isArray(v) ? v.map(str) : typeof v === 'string' ? v.split(/[,;]/).map((x) => x.trim()) : []).filter(Boolean);
/** "in 6 chapters", "twelve chapters" in what the model passed on. */
const NUM_WORDS: Record<string, number> = { three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20 };
export function chaptersIn(t: string): number | undefined {
  const m = /\b(\d{1,2}|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)\s+chapters?\b/i.exec(t);
  if (!m) return undefined;
  const n = /\d/.test(m[1]) ? Number(m[1]) : NUM_WORDS[m[1].toLowerCase()];
  return n >= 1 && n <= 60 ? n : undefined;
}

/** "about 9,000 words", "60k words" in a text. */
export function wordsIn(t: string): number | undefined {
  const m = /\d[\d,.]*\s*(k\s*)?(?:-\s*)?words?\b/i.exec(t);
  return m ? lengthWords(m[0]) : undefined;
}

/** Books whose rewrites are paused (book dir → until). */
const REWRITES_OFF = new Map<string, number>();

const NO_BOOK = 'This work has no book yet. Start one with book.setup (title, genre, the idea, the length).';

function bookOf(ctx: Pick<ToolCtx, 'workDir'>): Book | null { return Book.at(ctx.workDir); }

/** The writer for this run: the book, the run's model and its memory size. */
export function writerFor(ctx: ToolCtx, book: Book): Writer {
  if (!ctx.complete) throw new Error('Writing needs Work mode with a chat model.');
  return { book, complete: ctx.complete, ctx: Math.max(2048, ctx.contextTokens ?? 8192), signal: ctx.signal, progress: ctx.progress, model: ctx.model };
}

/** What a main character's card still lacks, as an editor would put it (the story partner pushes back). */
export function cardGaps(kind: CardKind, role: string, body: string): string[] {
  const b = body.toLowerCase();
  const gaps: string[] = [];
  if (kind === 'character' && /main|protagonist|lead|hero|heroine|narrator|antagonist|villain|love interest/i.test(role)) {
    if (!/\bwants?\b|\bgoal\b/.test(b)) gaps.push('a want: what are they chasing in the plot, concretely?');
    if (!/\bneeds?\b/.test(b)) gaps.push('a need: what do they really lack inside, often the opposite of the want?');
    if (!/\bwound|\bpast\b|\bhistory\b|\bbackstory/.test(b)) gaps.push('a wound: what happened to them that made them this way?');
    if (!/\bflaw|\bweakness|\bfault|\blie\b|false belief/.test(b)) gaps.push('a flaw: what do they get wrong, and what does it cost them?');
    if (!/\bvoice|\bspeaks?\b|\btalks?\b|\bspeech|\bsays\b/.test(b)) gaps.push('a voice: how do they talk, so they sound unlike anyone else?');
    if (!/\barc\b|\bchange|\bby the end|\bbecomes?\b/.test(b)) gaps.push('an arc: who are they on the last page?');
  }
  if (kind === 'rule' && !/\bcost|\bprice|\blimit|\bcan'?t\b|\bcannot\b|\bonly\b/.test(b)) gaps.push('a cost or a limit: what does this power or rule cost, and what can\'t it do?');
  if (kind === 'relationship' && !/\bwants?|\bneeds?|\bfears?|\bowes?|\bresent|\bjealous|\bcompet|\btension|\bconflict|\bfriction|\bsecret/.test(b)) gaps.push('friction: what does each want from the other that they can\'t both have?');
  return gaps;
}

/** The book in a few lines for the model (and the status tool). */
export function statusText(book: Book): string {
  const info = book.info()!;
  const o = book.outline();
  const p = book.progress();
  const order = book.order();
  const written = book.wordsWritten();
  const cards = book.cards();
  const qs = book.questions();
  const ed = book.edits();
  const nk = nextKeyOf(book);
  const next = nk ? { c: Number(nk.split('.')[0]), s: Number(nk.split('.')[1]) } : undefined;
  const left = minutesLeft(book);
  const kinds = CARD_KINDS.map((k) => [k, cards.filter((c) => c.kind === k).length] as const).filter(([, n]) => n).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`);
  const lines = [
    `"${info.title}" (${info.genre}), about ${info.words.toLocaleString('en-US')} words, ${info.pov}, ${info.tense} tense. Asks the user: ${info.ask === 'big' ? 'only about big turns' : info.ask === 'everything' ? 'about everything' : 'at the bible, the outline and each act'}. Pace: ${info.pace === 'chapter' ? 'stops after each chapter' : 'the whole book in one go'}.`,
    `Bible: ${kinds.length ? kinds.join(', ') : 'empty'}. Style guide: ${book.style().trim() ? 'yes' : 'not yet'}.`,
    `Outline: ${o.story ? 'story page' : 'no story page'}; ${o.chapters.length} chapters; ${o.chapters.filter((c) => c.scenes.length).length} with scenes planned.`,
    `Written: ${written.toLocaleString('en-US')} words, ${p.done.length} of ${order.length || '?'} planned scenes.${next ? ` Next: chapter ${next.c}, scene ${next.s}.` : order.length ? ' Every planned scene is written.' : ''}${left !== undefined && next ? ` About ${left < 90 ? `${left} min` : `${Math.round(left / 6) / 10} h`} left at this speed.` : ''}`,
  ];
  const open = qs.filter((q) => q.status === 'open');
  if (open.length) lines.push(`Questions waiting for the user: ${open.map((q) => `[${q.id}] ${q.question}${q.holds ? ` (writing waits for it before ${q.holds})` : ''}`).join(' | ')}`);
  const redo = qs.filter((q) => q.redo);
  if (redo.length) lines.push(`The user answered differently from Lotus's guess (rewrite those scenes with book.rewrite): ${redo.map((q) => `${q.question} → ${q.answer}; written on the guess: ${(q.writtenOn ?? []).join(', ')}`).join(' | ')}`);
  if (ed.scenes.length || ed.cards.length) lines.push(`The user edited ${[ed.scenes.length && `scenes ${ed.scenes.join(', ')}`, ed.cards.length && `cards ${ed.cards.join(', ')}`].filter(Boolean).join(' and ')} since Lotus saved them: run book.check to find later scenes that now clash.`);
  const issues = p.issues.slice(-5);
  if (issues.length) lines.push(`Problems the checks couldn't fix: ${issues.map((i) => `${i.at}: ${i.text}`).join(' | ')}`);
  const rv = Object.entries(p.reviews).slice(-3);
  if (rv.length) lines.push(`Latest reviews: ${rv.map(([c, r]) => `chapter ${c} ${r.score}/10${r.notes ? ` (${r.notes.slice(0, 100)})` : ''}`).join('; ')}`);
  return lines.join('\n');
}

export const bookSetup: Tool = {
  name: 'book.setup', label: 'Starting the book', risk: 'write',
  description: 'Start a book in this work (or change its basics): title, genre, the idea, length, point of view, tense, how often to ask the user, and whether to stop after each chapter. Call it once you know the idea; ask the user only what you can\'t reasonably guess.',
  parameters: { type: 'object', properties: {
    title: { type: 'string', description: 'Working title.' },
    genre: { type: 'string', description: 'e.g. fantasy, thriller, romance, mystery, literary, science fiction, horror.' },
    premise: { type: 'string', description: 'The idea in a few sentences: who, what they want, what stands in the way, the hook.' },
    length: { type: 'string', description: 'short story, novella, novel, or a number of words such as 60000.' },
    chapters: { type: 'integer', description: 'How many chapters, when the user said (otherwise Lotus picks from the length).' },
    pov: { type: 'string', description: 'Point of view, e.g. "third person limited, alternating Mara and Ion" or "first person, Mara".' },
    tense: { type: 'string', description: 'past or present', enum: ['past', 'present'] },
    audience: { type: 'string', description: 'Optional: adult, young adult, children…' },
    ask: { type: 'string', description: 'How often to ask the user about story choices: everything, normal (the default: the bible, the outline and the end of each act), big (only big turns).', enum: ['everything', 'normal', 'big'] },
    pace: { type: 'string', description: 'book = write the whole book in one go (questions at big turns); chapter = stop after each chapter for the user to read.', enum: ['book', 'chapter'] },
  }, required: ['title', 'genre', 'premise'] },
  describe: (a) => `Start the book “${str(a.title).slice(0, 60)}”`,
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Books live in Work mode.', summary: 'Not in Work mode' };
    const book = new Book(ctx.workDir);
    const old = book.info();
    const info: BookInfo = {
      title: str(a.title) || old?.title || 'Untitled', genre: str(a.genre) || old?.genre || 'fiction', premise: str(a.premise) || old?.premise || '',
      // A number wins over a kind ("novella"), and what the user wrote counts when the model left it out
      // (0.51 PC test: Gemma passed "novella" for a 9,000-word book and wrote 25,000 words).
      words: /\d/.test(str(a.length)) ? lengthWords(a.length) : wordsIn(str(a.premise)) ?? (old ? undefined : wordsIn(ctx.userText ?? '')) ?? (str(a.length) ? lengthWords(a.length) : old?.words ?? 80000),
      chapters: Number(a.chapters) > 0 ? Math.min(60, Math.round(Number(a.chapters))) : chaptersIn(`${str(a.premise)} ${str(a.length)}`) ?? old?.chapters ?? chaptersIn(ctx.userText ?? ''),
      pov: str(a.pov) || old?.pov || 'third person limited', tense: str(a.tense) === 'present' ? 'present' : str(a.tense) === 'past' ? 'past' : old?.tense ?? 'past',
      audience: str(a.audience) || old?.audience,
      ask: (['everything', 'normal', 'big'].includes(str(a.ask)) ? str(a.ask) : old?.ask ?? 'normal') as AskLevel,
      pace: (['book', 'chapter'].includes(str(a.pace)) ? str(a.pace) : old?.pace ?? 'book') as Pace,
      writing: old?.writing, created: old?.created ?? Date.now(),
    };
    book.setInfo(info);
    // The author's own words, kept apart: models' outlines drop details ("the blue teapot") that the
    // briefings then can't bring back (0.51 PC test).
    if (!old && ctx.userText?.trim()) book.setBrief(ctx.userText.slice(0, 12_000));
    if (!book.outline().story && info.premise) book.setOutline({ ...book.outline(), story: info.premise });
    const next = old ? 'Book settings updated.' : 'Book started. Next, build the story with the user: the main characters (book.card, kind character, with want, need, wound, flaw, voice and arc), how they pull on each other (kind relationship), the world\'s rules with their costs (kind rule) and key places. Read craft.guide pages "characters", "relationships", "world" and "shapes" first. Then the style guide (book.style), then the outline (book.plan or book.outline).';
    return { ok: true, text: `${next}\n\n${statusText(book)}`, summary: `${old ? 'Updated' : 'Started'} “${info.title}” · ${info.genre} · about ${info.words.toLocaleString('en-US')} words`, data: { book: { title: info.title } } };
  },
};

export const bookCard: Tool = {
  name: 'book.card', label: 'Writing a story card', risk: 'write',
  description: 'Add or update a card in the story bible: a character, place, thing, group, world rule, or a relationship between two characters ("Mara & Ion"). For main characters write: Looks, Voice (how they talk), Wants, Needs, Wound, False belief, Flaw, Never would, Arc, Secrets. For rules: how it works, its cost and its limits. For relationships: what each wants from the other, the friction, how it changes. Lotus says what a card still lacks.',
  parameters: { type: 'object', properties: {
    kind: { type: 'string', description: 'What the card is about.', enum: CARD_KINDS },
    name: { type: 'string', description: 'The name as it appears in the book (for a relationship: "Mara & Ion").' },
    role: { type: 'string', description: 'Characters: main, protagonist, antagonist, love interest, supporting, minor.' },
    aliases: { type: 'string', description: 'Other names or titles, comma separated (nicknames, "the Captain").' },
    details: { type: 'string', description: 'The card, as short "Field: value" lines (Looks: … Voice: … Wants: …).' },
    remove: { type: 'boolean', description: 'true to delete the card.' },
  }, required: ['kind', 'name'] },
  describe: (a) => `${a.remove ? 'Remove' : 'Save'} the card “${str(a.name).slice(0, 60)}”`,
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    const name = str(a.name).slice(0, 80);
    if (!name) return { ok: false, text: 'A card needs a name.', summary: 'No name' };
    if (a.remove === true) return book.removeCard(name) ? { ok: true, text: `Removed the card for ${name}.`, summary: `Removed ${name}` } : { ok: false, text: `There is no card called ${name}.`, summary: 'No such card' };
    const kind = (CARD_KINDS.includes(str(a.kind) as CardKind) ? str(a.kind) : 'character') as CardKind;
    const old = book.card(name);
    const details = str(a.details) || old?.body || '';
    const role = str(a.role) || old?.role || '';
    const card = book.saveCard({ kind, name, aliases: a.aliases !== undefined ? list(a.aliases) : old?.aliases ?? [], role: role || undefined, body: details });
    book.fingerprint([], true);
    const gaps = cardGaps(kind, role, details);
    const tip = gaps.length ? `\nStill missing: ${gaps.join(' ')} Ask the user or suggest something, then update the card.` : '';
    return { ok: true, text: `${old ? 'Updated' : 'Saved'} the ${kind} card "${name}" (${card.file}).${tip}`, summary: `${old ? 'Updated' : 'Added'} ${kind}: ${name}${gaps.length ? ` · ${gaps.length} gap${gaps.length === 1 ? '' : 's'}` : ''}`, data: { card: { kind, name, gaps: gaps.length } } };
  },
};

export const bookStyle: Tool = {
  name: 'book.style', label: 'Writing the style guide', risk: 'write',
  description: 'Save the book\'s style guide (voice, sentence rhythm, tone, how much description, dialogue habits, words to avoid) and a sample page of about 200-300 words in that voice. Every scene is written to match it, so the voice never drifts.',
  parameters: { type: 'object', properties: {
    guide: { type: 'string', description: 'The style guide, as short lines.' },
    sample: { type: 'string', description: 'A sample page in the book\'s voice (the user\'s own writing is best).' },
  }, required: ['guide'] },
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    const guide = str(a.guide), sample = str(a.sample);
    book.setStyle(`# Style guide\n\n${guide}\n${sample ? `\n# Sample page\n\n${sample}\n` : ''}`);
    return { ok: true, text: `Saved the style guide${sample ? ` and a ${wordCount(sample)}-word sample page` : ' (no sample page yet: one makes the voice much steadier)'}.`, summary: `Style guide saved${sample ? ' with a sample page' : ''}` };
  },
};

/** "Title | POV | place | cast, cast | beat; beat" (or "Title: beat; beat") → a scene. */
export function sceneFromLine(line: string, n: number): Scene {
  const parts = line.split('|').map((p) => p.trim());
  if (parts.length >= 2) {
    const [title, pov, place, cast, ...beats] = parts;
    return { n, title: title || `Scene ${n}`, pov: pov || undefined, place: place || undefined, cast: (cast ?? '').split(',').map((x) => x.trim()).filter(Boolean), beats: beats.join(';').split(';').map((b) => b.trim()).filter(Boolean) };
  }
  const m = /^([^:]{1,100}):\s*(.+)$/.exec(line);
  return { n, title: m ? m[1].trim() : `Scene ${n}`, cast: [], beats: (m ? m[2] : line).split(';').map((b) => b.trim()).filter(Boolean) };
}

export const bookOutline: Tool = {
  name: 'book.outline', label: 'Writing the outline', risk: 'write',
  description: 'Write or change the outline yourself, layer by layer: the story on one page, the chapters (one line each: "Title: what happens"), or one chapter\'s scenes (one line each: "Title | POV | place | cast, cast | beat; beat; beat"). Mark a layer approved once the user agreed. To have Lotus draft chapters or scenes, use book.plan.',
  parameters: { type: 'object', properties: {
    story: { type: 'string', description: 'The whole story on one page.' },
    shape: { type: 'string', description: 'The story shape, e.g. three acts, hero\'s journey, mystery clue trail, romance beats.' },
    chapters: { type: 'array', items: { type: 'string' }, description: 'Every chapter, in order, one line each: "Title: what happens and what changes".' },
    chapter: { type: 'integer', description: 'With scenes: the chapter they belong to.' },
    scenes: { type: 'array', items: { type: 'string' }, description: 'That chapter\'s scenes, one line each: "Title | POV | place | cast | beat; beat".' },
    approved: { type: 'string', description: 'The layer the user approved.', enum: ['story', 'chapters', 'scenes'] },
  } },
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    const o = book.outline();
    const did: string[] = [];
    if (str(a.story)) { o.story = str(a.story); did.push('story'); }
    if (str(a.shape)) { o.shape = str(a.shape); did.push('shape'); }
    const chs = list(a.chapters);
    if (Array.isArray(a.chapters) && chs.length) {
      o.chapters = chs.map((l, i) => {
        const m = /^(?:chapter\s*)?\d*[.):-]?\s*([^:]{1,120}):\s*(.+)$/i.exec(l);
        const old = o.chapters.find((c) => c.n === i + 1);
        return { n: i + 1, title: m ? m[1].trim() : l.slice(0, 80), summary: m ? m[2].trim() : l, act: old?.act ?? (i / chs.length < 0.25 ? 1 : i / chs.length < 0.75 ? 2 : 3), scenes: old?.scenes ?? [] };
      });
      did.push(`${chs.length} chapters`);
    }
    if (Array.isArray(a.scenes) && list(a.scenes).length) {
      const n = Number(a.chapter);
      const ch = o.chapters.find((c) => c.n === n);
      if (!ch) return { ok: false, text: `Chapter ${a.chapter} isn't in the outline. Write the chapters first.`, summary: 'No such chapter' };
      const done = book.progress().done.filter((k) => k.startsWith(`${n}.`));
      if (done.length) return { ok: false, text: `Chapter ${n} already has written scenes (${done.join(', ')}). Change a written scene with book.rewrite instead.`, summary: 'Chapter already written' };
      ch.scenes = list(a.scenes).map((l, i) => sceneFromLine(l, i + 1));
      did.push(`${ch.scenes.length} scenes for chapter ${n}`);
    }
    const ap = str(a.approved);
    if (ap === 'story' || ap === 'chapters' || ap === 'scenes') { o.approved = { ...(o.approved ?? {}), [ap]: true }; did.push(`${ap} approved`); }
    if (!did.length) return { ok: false, text: 'Nothing to change: give story, chapters, or a chapter and its scenes.', summary: 'Nothing changed' };
    book.setOutline(o);
    return { ok: true, text: `Outline updated (${did.join(', ')}).\n${outlineText(o, false).slice(0, 3000)}`, summary: `Outline: ${did.join(', ')}` };
  },
};

export const bookPlan: Tool = {
  name: 'book.plan', label: 'Planning the book', risk: 'write',
  description: 'Have Lotus draft the outline from the story page and the bible: layer "chapters" plans every chapter (a paragraph each, in acts); layer "scenes" plans the beats of one chapter, or of every chapter with chapter 0. Show the result to the user to approve or change.',
  parameters: { type: 'object', properties: {
    layer: { type: 'string', description: 'What to plan.', enum: ['chapters', 'scenes'] },
    chapter: { type: 'integer', description: 'For scenes: the chapter (0 = every chapter without scenes).' },
    count: { type: 'integer', description: 'For chapters: how many (default from the length).' },
    notes: { type: 'string', description: 'What the user wants in the plan.' },
  }, required: ['layer'] },
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    const w = writerFor(ctx, book);
    if (str(a.layer) === 'chapters') {
      const chs = await planChapters(w, { count: a.count ? Number(a.count) : undefined, notes: str(a.notes) });
      return { ok: true, text: `Planned ${chs.length} chapters:\n${outlineText(book.outline(), false).slice(0, 6000)}\n\nShow the user the plan (shortly) and ask if they want changes; then plan the scenes.`, summary: `Planned ${chs.length} chapters` };
    }
    const n = Number(a.chapter ?? 0);
    const todo = n > 0 ? [n] : book.outline().chapters.filter((c) => !c.scenes.length).map((c) => c.n);
    if (!todo.length) return { ok: false, text: 'Every chapter already has scenes. Change one with book.outline.', summary: 'Nothing to plan' };
    let count = 0;
    for (const c of todo) count += (await planScenes(w, c, str(a.notes))).length;
    return { ok: true, text: `Planned ${count} scenes for ${todo.length === 1 ? `chapter ${todo[0]}` : `${todo.length} chapters`}:\n${outlineText(book.outline(), true, todo.length === 1 ? todo[0] : undefined).slice(0, 6000)}`, summary: `Planned ${count} scenes` };
  },
};

export const bookAsk: Tool = {
  name: 'book.ask', label: 'Saving a story question', risk: 'read',
  description: 'Put a story question to the user without stopping: a choice with your recommendation (a death, a twist, the ending, a new main character, a change to a world rule). It waits in the Book panel; writing goes on with your recommendation unless the question must be answered first (holds). Group questions at natural breaks. Decide small things yourself.',
  parameters: { type: 'object', properties: {
    question: { type: 'string', description: 'The question, one or two sentences.' },
    options: { type: 'array', items: { type: 'string' }, description: '2 to 4 short choices.' },
    recommended: { type: 'string', description: 'Your recommended choice (one of the options).' },
    big: { type: 'boolean', description: 'true when it changes the story a lot.' },
    holds: { type: 'string', description: 'Optional: "chapter.scene" (e.g. "7.2") that must not be written before the user answers (only for things that can\'t easily be undone).' },
  }, required: ['question', 'options'] },
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    const options = list(a.options).slice(0, 4);
    if (options.length < 2) return { ok: false, text: 'Give 2 to 4 choices.', summary: 'Too few choices' };
    const holds = /^\d+\.\d+$/.test(str(a.holds)) ? str(a.holds) : undefined;
    const q = addQuestion(book, { question: str(a.question).slice(0, 400), options, recommended: str(a.recommended) || options[0], big: a.big === true, ...(holds ? { holds } : {}) });
    const open = book.questions().filter((x) => x.status === 'open').length;
    return { ok: true, text: `Saved as ${q.id}. ${holds ? `Writing stops before ${holds} until the user answers.` : 'Keep working on your recommendation; the user can change it later.'} ${open} question${open === 1 ? '' : 's'} waiting.`, summary: `Question for you: ${q.question.slice(0, 70)}`, data: { question: q } };
  },
};

export const bookRead: Tool = {
  name: 'book.read', label: 'Reading the book', risk: 'read',
  description: 'Read part of the book folder: the bible (all cards in short), one card, the style guide, the outline (with scene beats), the running record, the questions, a chapter or scene\'s text, or search every written scene for words.',
  parameters: { type: 'object', properties: {
    what: { type: 'string', description: 'What to read.', enum: ['bible', 'card', 'style', 'outline', 'record', 'questions', 'chapter', 'scene', 'search'] },
    name: { type: 'string', description: 'For card: the name.' },
    chapter: { type: 'integer', description: 'For chapter, scene and outline (one chapter).' },
    scene: { type: 'integer', description: 'For scene.' },
    query: { type: 'string', description: 'For search: the words to find.' },
  }, required: ['what'] },
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    const what = str(a.what);
    const ch = Number(a.chapter), sc = Number(a.scene);
    const done = (text: string, summary: string) => ({ ok: true, text: text.slice(0, 40_000) || '(empty)', summary });
    switch (what) {
      case 'bible': return done(book.cards().map((c) => `${c.name} (${c.kind}${c.role ? `, ${c.role}` : ''}): ${c.body.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n'), `Read the bible (${book.cards().length} cards)`);
      case 'card': { const c = book.card(str(a.name)); return c ? done(`${c.name} (${c.kind}${c.role ? `, ${c.role}` : ''})${c.aliases.length ? `\nAliases: ${c.aliases.join(', ')}` : ''}\n${c.body}`, `Read ${c.name}`) : { ok: false, text: `No card called ${str(a.name)}. Cards: ${book.cards().map((x) => x.name).join(', ')}`, summary: 'No such card' }; }
      case 'style': return done(book.style(), 'Read the style guide');
      case 'outline': return done(outlineText(book.outline(), true, ch > 0 ? ch : undefined), 'Read the outline');
      case 'record': { const r = book.record(); return done(JSON.stringify({ time: r.day, people: r.people, promises: r.promises, facts: r.facts.slice(-40) }, null, 1), 'Read the running record'); }
      case 'questions': return done(book.questions().map((q) => `[${q.id}] ${q.status}${q.answer ? ` → ${q.answer}` : ''}: ${q.question} (${q.options.join(' / ')}; recommended ${q.recommended})`).join('\n'), 'Read the questions');
      case 'chapter': return ch > 0 ? done(book.chapterText(ch), `Read chapter ${ch}`) : { ok: false, text: 'Give the chapter number.', summary: 'No chapter' };
      case 'scene': { const t = ch > 0 && sc > 0 ? book.scene(ch, sc) : null; return t ? done(t, `Read chapter ${ch}, scene ${sc}`) : { ok: false, text: `Chapter ${ch}, scene ${sc} isn't written yet.`, summary: 'Not written yet' }; }
      case 'search': {
        const q = str(a.query).toLowerCase();
        if (!q) return { ok: false, text: 'Give the words to find.', summary: 'Nothing to find' };
        const hits: string[] = [];
        for (const x of book.order()) {
          const t = book.scene(x.c, x.s);
          if (!t) continue;
          for (const s of t.split(/(?<=[.!?])\s+/)) if (s.toLowerCase().includes(q)) { hits.push(`${x.key}: ${s.trim().slice(0, 240)}`); if (hits.length >= 40) break; }
          if (hits.length >= 40) break;
        }
        return done(hits.join('\n') || `"${str(a.query)}" isn't in any written scene.`, `Found ${hits.length} place${hits.length === 1 ? '' : 's'}`);
      }
      default: return { ok: false, text: 'what must be one of: bible, card, style, outline, record, questions, chapter, scene, search.', summary: 'Unknown part' };
    }
  },
};

export const bookStatus: Tool = {
  name: 'book.status', label: 'Looking at the book', risk: 'read',
  description: 'Where the book stands: the bible, the outline, words written, the next scene, time left, waiting questions, the user\'s edits, problems found and the latest reviews.',
  parameters: { type: 'object', properties: {} },
  async run(_a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    return { ok: true, text: statusText(book), summary: `${book.wordsWritten().toLocaleString('en-US')} words written` };
  },
};

/** One line for the step while the book is being written. */
export function writeSummary(r: Awaited<ReturnType<typeof writeBook>>): string {
  return `${r.scenes.length ? `Wrote ${r.scenes.length} scene${r.scenes.length === 1 ? '' : 's'} (${r.words.toLocaleString('en-US')} words)` : 'Nothing new written'} · ${r.total.toLocaleString('en-US')} of ${r.target.toLocaleString('en-US')} words`;
}

export const bookWrite: Tool = {
  name: 'book.write', label: 'Writing the book', risk: 'write',
  description: 'Write the book from its next unwritten scene, scene by scene (each packed with what it needs, checked against the bible, recorded and saved). It plans scenes for chapters that have none, and picks up where it stopped after Stop or a restart. until: scene, chapter, act or end. It stops early when a question must be answered first or the user asked to read each chapter.',
  parameters: { type: 'object', properties: {
    until: { type: 'string', description: 'How far to write.', enum: ['scene', 'chapter', 'act', 'end'] },
  } },
  describe: (a) => `Write the book (until ${str(a.until) || 'the end'})`,
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    if (!book.outline().story && !book.info()?.premise) return { ok: false, text: 'The book has no story yet. Write the story page (book.outline) first.', summary: 'No story yet' };
    const ed = book.edits();
    if (ed.cards.length) return { ok: false, text: `The user changed the cards ${ed.cards.join(', ')} since Lotus saved them. Run book.check first, so later scenes don't clash with the change.`, summary: 'Check the user\'s edits first' };
    const until = (['scene', 'chapter', 'act', 'end'].includes(str(a.until)) ? str(a.until) : 'end') as Until;
    const r = await writeBook(writerFor(ctx, book), until);
    const fixes = r.scenes.reduce((n, s) => n + s.fixed.length, 0);
    const open = r.scenes.flatMap((s) => s.open.map((o) => `${s.key}: ${o}`));
    const waiting = r.stop.startsWith('Waiting for your answer');
    const text = [
      `${r.stop}`,
      waiting ? 'The question waits in the Book panel. Tell the user, shortly, and stop here; calling book.write again writes nothing until they answer. If an unplanned death was a mistake, book.rewrite that scene with a note that they live: that answers it.' : '',
      writeSummary(r),
      fixes ? `The checks fixed ${fixes} slip${fixes === 1 ? '' : 's'} in place.` : '',
      open.length ? `Flagged but not fixed (Lotus already tried; the checks can be wrong about memories or quotes). Mention them to the user; rewrite only a clear mistake, once: ${open.slice(0, 8).join(' | ')}` : '',
      r.reviews.length ? `Reviews: ${r.reviews.map((x) => `chapter ${x.chapter}: ${x.score ?? '?'}/10${x.rewrote ? ` (scene ${x.rewrote} rewritten)` : ''}`).join('; ')}` : '',
      r.questions.length ? `Questions waiting for the user: ${r.questions.map((q) => q.question).join(' | ')}` : '',
      r.next ? `Next: scene ${r.next}${r.minutesLeft !== undefined ? `, about ${r.minutesLeft < 90 ? `${r.minutesLeft} min` : `${Math.round(r.minutesLeft / 6) / 10} h`} left at this speed` : ''}. Say what was written and what's next; don't paste the text.` : 'The whole outline is written. Offer to export it (book.export) as Word, EPUB or PDF.',
    ].filter(Boolean).join('\n');
    return { ok: true, text, summary: writeSummary(r), data: { book: { words: r.total, target: r.target, next: r.next ?? null } } };
  },
};

export const bookRewrite: Tool = {
  name: 'book.rewrite', label: 'Rewriting a scene', risk: 'write',
  description: 'Rewrite one written scene with notes (the user\'s wish, a review, a changed answer), checked against the bible again. Keeps the scene\'s facts unless the notes change them.',
  parameters: { type: 'object', properties: {
    chapter: { type: 'integer', description: 'Chapter number.' },
    scene: { type: 'integer', description: 'Scene number.' },
    notes: { type: 'string', description: 'What to change.' },
  }, required: ['chapter', 'scene', 'notes'] },
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    // A model can chase one flagged sentence for ever (0.51 PC test: ~20 rewrite/check rounds on one
    // scene). Three rewrites of a scene within the hour is the limit; the rest is for the user.
    const key = sceneKey(Number(a.chapter), Number(a.scene));
    const userAsked = /user|author/i.test(str(a.notes));
    const next = nextKeyOf(book);
    const goOn = next ? `Call book.write to write the next scene (${next}).` : 'The book is written: tell the user it is done and offer book.export.';
    // After a refusal, rewrites stay off for this book for 20 minutes: small models kept calling, scene
    // after scene (0.51 PC test: 30 calls, 7 refused, 4 for scenes that don't exist).
    const off = REWRITES_OFF.get(book.dir) ?? 0;
    if (!userAsked && off > Date.now()) return { ok: false, text: `Rewrites are paused for now. ${goOn}`, summary: 'Rewrites paused' };
    if (!book.scene(Number(a.chapter), Number(a.scene))) return { ok: false, text: `Scene ${key} isn't written (or doesn't exist). ${goOn}`, summary: 'No such scene' };
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString().slice(0, 16);
    const log = book.progress().log.filter((l) => l.slice(0, 16) >= hourAgo);
    const recent = log.filter((l) => l.includes(` rewrote ${key}:`)).length;
    const all = log.filter((l) => l.includes(' rewrote ')).length;
    if (!userAsked && (recent >= 3 || all >= 12)) {
      REWRITES_OFF.set(book.dir, Date.now() + 20 * 60_000);
      return { ok: false, text: `${recent >= 3 ? `Scene ${key} was rewritten ${recent} times` : `${all} scenes were rewritten`} in the last hour. Leave it: tell the user what is still flagged (it may be a false alarm, such as a memory of someone dead). ${goOn}`, summary: 'Rewritten enough for now' };
    }
    const r = await rewriteScene(writerFor(ctx, book), Number(a.chapter), Number(a.scene), str(a.notes));
    const qs = book.questions();
    let changed = false;
    for (const q of qs) if (q.redo && q.writtenOn?.includes(r.key)) { q.writtenOn = q.writtenOn.filter((k) => k !== r.key); if (!q.writtenOn.length) q.redo = false; changed = true; }
    if (changed) book.setQuestions(qs);
    return { ok: true, text: `Rewrote chapter ${a.chapter}, scene ${a.scene} (${r.words} words).${r.fixed.length ? ` Fixed: ${r.fixed.join('; ')}.` : ''}${r.open.length ? ` Still flagged: ${r.open.join('; ')}. The checks can be wrong (a memory, a dream, someone quoted); don't rewrite again for this alone. Mention it to the user and carry on.` : ''}`, summary: `Rewrote ${r.key} · ${r.words} words` };
  },
};

export const bookCheck: Tool = {
  name: 'book.check', label: 'Checking the book', risk: 'write',
  description: 'Continuity checks. Without a chapter: finds the user\'s edits to scenes and cards and the later scenes that now clash with them (fix: true corrects them in place). With a chapter: checks every scene of it against the bible and the record again and fixes slips in place.',
  parameters: { type: 'object', properties: {
    chapter: { type: 'integer', description: 'Optional: re-check this chapter.' },
    fix: { type: 'boolean', description: 'Correct clashes in place (default true).' },
  } },
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    const w = writerFor(ctx, book);
    const n = Number(a.chapter ?? 0);
    if (n > 0) {
      const ch = book.outline().chapters.find((c) => c.n === n);
      if (!ch) return { ok: false, text: `There is no chapter ${n}.`, summary: 'No such chapter' };
      const fixed: string[] = [], open: string[] = [];
      for (const sc of ch.scenes) {
        const t = book.scene(n, sc.n);
        if (!t) continue;
        const r = await checkScene(w, ch, sc, t);
        if (r.text !== t) { book.setScene(n, sc.n, r.text); book.fingerprint([sceneKey(n, sc.n)]); }
        fixed.push(...r.fixed.map((f) => `${n}.${sc.n} ${f}`)); open.push(...r.open.map((o) => `${n}.${sc.n} ${o}`));
      }
      return { ok: true, text: `Checked chapter ${n}. ${fixed.length ? `Fixed: ${fixed.join('; ')}.` : 'Nothing to fix.'}${open.length ? ` Still flagged (may be false alarms; mention them to the user, don't loop): ${open.join('; ')}.` : ''}`, summary: `Checked chapter ${n} · ${fixed.length} fixed` };
    }
    const r = await checkEdits(w, a.fix !== false);
    if (!r.scenes.length && !r.cards.length) return { ok: true, text: 'No edits since Lotus last saved the book.', summary: 'No edits to check' };
    const lines = r.clashes.map((c) => `${c.at}: ${c.problem}${c.fixed ? ' (fixed)' : ''}`);
    return { ok: true, text: `Your edits: ${[r.scenes.length && `scenes ${r.scenes.join(', ')}`, r.cards.length && `cards ${r.cards.join(', ')}`].filter(Boolean).join('; ')}. ${lines.length ? `Later scenes that clashed:\n${lines.join('\n')}` : 'No later scene clashes with them.'}`, summary: `${r.clashes.length} clash${r.clashes.length === 1 ? '' : 'es'} with your edits${r.clashes.some((c) => c.fixed) ? ', fixed' : ''}` };
  },
};

export const bookExport: Tool = {
  name: 'book.export', label: 'Exporting the book', risk: 'write',
  description: 'Save the written book as a file the user can open, share or print: docx (Word), epub (e-readers and phones), pdf (print), md or txt. It shows as a card under your answer.',
  parameters: { type: 'object', properties: {
    format: { type: 'string', description: 'The file type.', enum: EXPORT_FORMATS },
    author: { type: 'string', description: 'Optional author name for the title page.' },
  }, required: ['format'] },
  async run(a, ctx) {
    const book = bookOf(ctx);
    if (!book || !ctx.workDir) return { ok: false, text: NO_BOOK, summary: 'No book yet' };
    const format = (EXPORT_FORMATS.includes(str(a.format) as ExportFormat) ? str(a.format) : 'docx') as ExportFormat;
    const r = await exportBook(book, ctx.workDir, format, str(a.author));
    return { ok: true, text: `Saved ${r.file}: ${r.chapters} chapters, ${r.words.toLocaleString('en-US')} words. The user sees it as a card and can open it.${format === 'pdf' ? ' (The PDF uses a standard font: letters outside Western European languages are best read in the Word or EPUB file.)' : ''}`, summary: `Exported ${r.title}`, data: { artifact: { file: r.file, title: r.title, kind: r.kind, path: r.path } } };
  },
};

export const craftGuide: Tool = {
  name: 'craft.guide', label: 'Reading the craft guide', risk: 'read',
  description: `Read a page of Lotus's guide to the craft of fiction before helping with that part: ${CRAFT.map((p) => p.id).join(', ')}.`,
  parameters: { type: 'object', properties: { page: { type: 'string', description: 'The page.', enum: CRAFT.map((p) => p.id) } }, required: ['page'] },
  async run(a) {
    const p = craftPage(str(a.page));
    return p ? { ok: true, text: `${p.title}\n${p.text}`, summary: `Read “${p.title}”` } : { ok: false, text: `Pages: ${CRAFT.map((x) => x.id).join(', ')}`, summary: 'No such page' };
  },
};

export const BOOK_TOOLS: Tool[] = [bookSetup, bookCard, bookStyle, bookOutline, bookPlan, bookAsk, bookRead, bookStatus, bookWrite, bookRewrite, bookCheck, bookExport, craftGuide];

/** Answers a story question from the Book panel. An answer unlike Lotus's guess marks the scenes written on the guess for a rewrite. */
export function answerQuestion(book: Book, id: string, answer: string): Question | null {
  const qs = book.questions();
  const q = qs.find((x) => x.id === id);
  if (!q) return null;
  const guess = q.status === 'assumed' ? q.answer : undefined;
  q.answer = answer.trim();
  q.status = 'answered';
  q.redo = !!(guess && guess !== q.answer && q.writtenOn?.length);
  if (!q.redo) q.writtenOn = [];
  book.setQuestions(qs);
  return q;
}

/** Scene keys sorted in reading order (for the Book panel). */
export const sortKeys = (keys: string[]) => [...keys].sort(compareKeys);

/** 0.51: the book as the Book panel shows it (novel_book). Null when the work has no book. */
export function bookSnapshot(workDir: string | null | undefined) {
  const book = Book.at(workDir ?? undefined);
  const info = book?.info();
  if (!book || !info) return null;
  const p = book.progress();
  const o = book.outline();
  return {
    info: { title: info.title, genre: info.genre, words: info.words, pov: info.pov, tense: info.tense, ask: info.ask, pace: info.pace },
    words: book.wordsWritten(),
    style: !!book.style().trim(),
    story: o.story,
    cards: book.cards().map((c) => ({ kind: c.kind, name: c.name, role: c.role ?? '', body: c.body, gaps: cardGaps(c.kind, c.role ?? '', c.body).length })),
    chapters: o.chapters.map((ch) => ({ n: ch.n, title: ch.title, summary: ch.summary, act: ch.act ?? 0, review: p.reviews[String(ch.n)] ?? null,
      scenes: ch.scenes.map((s) => { const t = book.scene(ch.n, s.n); return { n: s.n, title: s.title, done: p.done.includes(sceneKey(ch.n, s.n)), words: t ? wordCount(t) : 0 }; }) })),
    questions: book.questions().filter((q) => q.status !== 'answered' || q.redo),
    next: nextKeyOf(book) ?? null,
    minutesLeft: minutesLeft(book) ?? null,
    edits: book.edits(),
    issues: p.issues.slice(-6),
    dir: book.dir,
  };
}

/** 0.51: the Book panel's settings (how often Lotus asks; the whole book or chapter by chapter). */
export function setBookSettings(workDir: string | null | undefined, s: { ask?: string; pace?: string }): boolean {
  const book = Book.at(workDir ?? undefined);
  const info = book?.info();
  if (!book || !info) return false;
  if (s.ask === 'everything' || s.ask === 'normal' || s.ask === 'big') info.ask = s.ask;
  if (s.pace === 'book' || s.pace === 'chapter') info.pace = s.pace;
  book.setInfo(info);
  return true;
}
