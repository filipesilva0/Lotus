// 0.51 Novel mode in Work: when a piece of work has a book, or the user asks Work to write a novel or
// a story, Work becomes a story partner and novelist: its own short tool list, a prompt about the
// craft and about when to ask, and the book's state in front of it every time.

import { Book, wordCount } from './book';
import { nextKeyOf } from './writer';
import { BOOK_TOOLS, statusText } from './tools';

/** "write a novel", "help me plan my fantasy book", "start a novella about…" (not a book report or club). */
export const NOVEL_WORDS = /\b(write|writing|draft|start|plan|outline|create|develop|help me (?:write|with|plan)|work on|continue)\b[^.?!\n]{0,60}\b(novel|novella|novelette|book|story|stories|saga|fiction|fanfic(?:tion)?|trilogy)\b/i;
const NOT_NOVEL = /\b(book|story)[- ](report|review|summary|club|keeping|cover)\b|\buser stor(y|ies)\b|\bbook(ing)? (a|an|the) (table|flight|room|hotel|appointment)\b|\bstorybook\b|\bstoryboard/i;

export function novelMode(o: { workDir?: string; said: string; force?: boolean }): boolean {
  if (!o.workDir || o.force === false) return false;
  if (o.force === true || Book.at(o.workDir)) return true;
  return NOVEL_WORDS.test(o.said) && !NOT_NOVEL.test(o.said);
}

/** Tools a novel run gets: the book's own, asking, the plan checklist, artifacts and web research. */
export const NOVEL_TOOLS = new Set([...BOOK_TOOLS.map((t) => t.name), 'ask.user', 'plan.set', 'plan.check', 'artifact.write', 'artifact.read', 'web.search', 'web.read']);
/** Tools only novel runs get. */
export const NOVEL_ONLY = new Set(BOOK_TOOLS.map((t) => t.name));
/** Steps a novel run may take (the writing itself is one long step). */
export const NOVEL_MAX_TURNS = 60;

const ASKING: Record<string, string> = {
  everything: 'The user wants to be asked about everything: check each card, the outline and each chapter with them before going on (ask.user), and stop after each chapter.',
  normal: 'Ask the user at the big moments: once the main characters and world are drafted, once the outline is drafted, and at the end of each act. Decide small things (a shopkeeper\'s name, the weather) yourself.',
  big: 'The user wants few questions: decide almost everything yourself on your best judgement, and only ask about big turns (a main character\'s death, the ending, a major twist) with book.ask.',
};

export function novelPrompt(workDir: string): string {
  const book = Book.at(workDir);
  const info = book?.info();
  const state = book && info ? `\n\nThe book so far:\n${statusText(book)}` : '\n\nThere is no book in this work yet.';
  return `\n\nYou are in Lotus's Novel mode: a story partner and novelist working with the user on a book. The book lives in a folder on disk (the bible, style guide, outline, running record and chapters), so nothing is forgotten, however long it gets. You never write the book's text in your replies: Lotus writes it scene by scene with book.write.
How the work goes:
1. The idea. If there is no book yet, learn the idea (genre, length, tone, characters the user already has), ask only what you can't guess (ask.user, 2-4 short options), then book.setup.
2. Build the story together, like a good editor: lead with questions and ideas, and push back on weak spots. Main characters (book.card kind character): want, need, wound, false belief, flaw, voice, never-would, arc, secrets. Every important pair (kind relationship): what each wants from the other, the friction, how it shifts. The world (kind rule, place, group, thing): how things work, what they cost, their limits; ask the questions a reader will ask. Read craft.guide pages (characters, relationships, world, shapes and the genre's page) before this.
3. The voice: book.style with a style guide and a sample page (ask the user for a page of their own writing if they have one).
4. The outline in three layers, approved one at a time: the story on one page (book.outline story), the chapters (book.plan chapters), the scenes (book.plan scenes). Show each layer in short and ask for changes.
5. Writing: book.write. It packs each scene, writes it, checks it against the bible, records what changed and saves it; it carries on after Stop or a restart. Between chapters, tell the user in a few lines what happened and how it went; don't paste the text.
6. Edits and choices: when the user changed cards or scenes, run book.check. Rewrite a scene the user didn't like with book.rewrite. Offer book.export (Word, EPUB, PDF) when the book or a part of it is done.
Asking: ${ASKING[info?.ask ?? 'normal']} For a choice that changes the story while you keep working, use book.ask with your recommendation; never sit idle waiting unless the step can't be undone.
Keep replies short and in plain words. Always say what you saved and what comes next.${state}`;
}

/**
 * 0.51: before a novel run finishes. Small models said "I have finished the novella" with no book, or
 * set the book up and then typed prose into the chat, which isn't saved (PC test round 3).
 */
export function novelFinishCheck(workDir: string | null | undefined, steps: { tool: string; status: string }[], reply: string): string | null {
  // A question at the end of a short reply is the model asking; at the end of a chapter typed into the
  // chat ("Shall I go on?") it isn't (0.51 PC test: 5 rounds of prose in chat).
  const book = Book.at(workDir ?? undefined);
  const wrote = steps.some((s) => s.tool === 'book.write' && s.status === 'done');
  // Claims of progress no step made (0.51 PC test: "Chapter 2 complete… The book is finished" with one
  // scene written and no tool called) are answered with the real numbers, question or not.
  const claim = !wrote && book?.info() ? progressClaimGap(book, reply) : null;
  if (claim) return `${claim} Call book.write to write it; don't say chapters are written unless book.write wrote them.`;
  const asking = (/\?\s*$/.test(reply.trim()) && wordCount(reply) < 300) || steps.some((s) => s.tool === 'ask.user');
  if (asking) return null;
  if (!book?.info()) {
    return wordCount(reply) > 400 || /\b(finished|wrote|written|complete)\b/i.test(reply)
      ? 'There is no book in this work yet, and text in the chat is not saved as a book. Start it with book.setup (title, genre, premise, length, chapters), then write it with book.write.'
      : null;
  }
  if (wrote) return null;
  if (!book.outline().story && !book.info()?.premise) return null;
  if (book.outline().chapters.length && !nextKeyOf(book)) return null;
  if (book.questions().some((q) => q.status === 'open' && q.holds)) return null;
  return wordCount(reply) > 300
    ? 'Prose in the chat is not saved in the book. Write the book with book.write: it writes, checks and saves every scene.'
    : 'The book is set up but not written yet. If the user asked you to write it, call book.write now; if you are waiting for the user on a story choice, ask them plainly.';
}

const CLAIMS = /\b(chapter \d+ (?:is |has been |have been |was |is now |now )?(complete|completed|finished|done|written|saved)|book is (?:already |now )?(finished|complete|done|written)|(all|every) (\d+ |six |the )?chapters? (are |have been )?(written|complete|done|saved)|(finished|completed|done) (writing )?(the (book|novel|novella|story)|(all|every) (\d+ |six |the )?chapters?)|words written)\b/i;

/** The book's real progress, when the reply claims more than is written; otherwise null. */
export function progressClaimGap(book: Book, reply: string): string | null {
  const next = nextKeyOf(book);
  if (!next && book.outline().chapters.length) return null;
  const all = book.order();
  const done = all.filter((x) => book.scene(x.c, x.s)).length;
  // Once writing has started, a reply that tells chapters past the last one written is a claim too
  // (0.51 PC test: "Chapter 3 has been written. … Old Teodor dies…" with no tool called).
  const lastWritten = Math.max(0, ...all.filter((x) => book.scene(x.c, x.s)).map((x) => x.c));
  const ahead = done > 0 && [...reply.matchAll(/\bchapter\s+(\d+)\b/gi)].some((m) => Number(m[1]) > lastWritten) && wordCount(reply) > 40;
  if (!CLAIMS.test(reply) && !ahead) return null;
  return `The book has ${done} of ${all.length || '?'} planned scenes written (${book.wordsWritten().toLocaleString('en-US')} of ${(book.info()?.words ?? 0).toLocaleString('en-US')} words); the next is ${next ?? 'the first scene'}.`;
}

/** 0.51: added to a novel run's reply when it still claims more than the book holds after the send-backs. */
export function novelReplyNote(workDir: string | null | undefined, reply: string, steps: { tool: string; status: string }[] = []): string | null {
  // A run that wrote reports its own progress truly ("Chapter 2 is written"); only claims without writing get the line.
  if (steps.some((s) => s.tool === 'book.write' && s.status === 'done')) return null;
  const book = Book.at(workDir ?? undefined);
  if (!book?.info()) return null;
  const gap = progressClaimGap(book, reply);
  return gap ? `(Lotus: ${gap} Say "keep going" to write the rest.)` : null;
}
