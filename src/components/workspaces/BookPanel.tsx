// 0.51 Novel mode: the Book panel, beside the Artifacts in Work's right pane. It shows the book as it
// stands (words written, time left, chapters with their scenes and reviews, the bible's cards), the
// story questions waiting for the user with Lotus's recommendation, the book's settings, and the
// buttons that hand Work its next step (keep writing, check my edits, export).

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, BookOpen, Check, ChevronLeft, FileDown, FolderOpen, Play, SearchCheck } from 'lucide-react';
import { Banner, Btn, IconBtn, Progress, Select, cx } from '../common/ui';
import { MarkdownLite } from '../../lib/markdownLite';
import { agentAvailable, novelAnswer, novelBook, novelSettings, novelText, type BookQuestion, type BookSnapshot } from '../../lib/agent';
import { revealPath } from '../../lib/open';
import type { Work } from '../../work/store';

/** What Book panel buttons ask Work to do (the agent runs the book's tools). */
export const BOOK_ASKS = {
  write: 'Keep writing the book from where it stopped.',
  check: 'I edited the book. Check my changes and fix the later scenes that clash with them.',
  export: (f: string) => `Export the book as ${f}.`,
  redo: (q: BookQuestion) => `I answered "${q.question}" with "${q.answer}". Rewrite the scenes that were written on your guess (${(q.writtenOn ?? []).join(', ')}) to match.`,
};

const KIND_LABEL: Record<string, string> = { character: 'Characters', relationship: 'Relationships', place: 'Places', group: 'Groups', thing: 'Things', rule: 'World rules' };
const timeLeft = (m: number | null) => (m === null ? '' : m < 1 ? 'almost done' : m < 90 ? `about ${m} min left` : `about ${Math.round(m / 6) / 10} h left`);

/** Re-reads the book while it is open, more often while Work is busy on it. */
export function useBook(workId: string, busy: boolean) {
  const [book, setBook] = useState<BookSnapshot | null>(null);
  const refresh = useCallback(async () => {
    if (!agentAvailable()) return;
    try { setBook(await novelBook(workId)); } catch { /* core busy */ }
  }, [workId]);
  useEffect(() => { setBook(null); void refresh(); }, [refresh]);
  useEffect(() => {
    const t = window.setInterval(() => void refresh(), busy ? 4000 : 20000);
    return () => window.clearInterval(t);
  }, [refresh, busy]);
  return { book, refresh };
}

const Section: React.FC<{ title: string; children: React.ReactNode; right?: React.ReactNode }> = ({ title, children, right }) => (
  <section className="mb-4">
    <h3 className="flex items-center gap-2 px-1 mb-1.5 text-[12px] font-semibold text-[var(--color-text-muted)]"><span className="flex-1">{title}</span>{right}</h3>
    {children}
  </section>
);

const QuestionCard: React.FC<{ q: BookQuestion; busy: boolean; onAnswer: (a: string) => void; onRedo: () => void }> = ({ q, busy, onAnswer, onRedo }) => (
  <div className="mb-2 rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] p-3">
    <p className="text-[13px] leading-snug font-medium">{q.question}</p>
    {q.status === 'assumed' && <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Writing went on with Lotus's pick: {q.answer}. Change it if you like.</p>}
    {q.holds && q.status === 'open' && <p className="mt-1 text-[12px] text-[var(--c-orange)]">Writing waits for this before chapter {q.holds.replace('.', ', scene ')}.</p>}
    {q.redo ? (
      <div className="mt-2 flex items-center gap-2">
        <p className="flex-1 text-[12px] text-[var(--color-text-muted)]">You chose {q.answer}. {(q.writtenOn ?? []).length} scene{(q.writtenOn ?? []).length === 1 ? ' was' : 's were'} written on the other choice.</p>
        <Btn size="sm" disabled={busy} onClick={onRedo}>Rewrite them</Btn>
      </div>
    ) : (
      <div className="mt-2 flex flex-wrap gap-1.5">
        {q.options.map((o) => (
          <Btn key={o} size="sm" variant={o === (q.status === 'assumed' ? q.answer : q.recommended) ? 'primary' : 'secondary'} onClick={() => onAnswer(o)}
            title={o === q.recommended ? "Lotus's recommendation" : undefined}>{o}{o === q.recommended ? ' (recommended)' : ''}</Btn>
        ))}
      </div>
    )}
  </div>
);

export const BookPanel: React.FC<{ work: Work; book: BookSnapshot; onRefresh: () => void }> = ({ work, book, onRefresh }) => {
  const workId = work.activeId;
  const [reading, setReading] = useState<{ title: string; text: string | null } | null>(null);
  const [card, setCard] = useState<BookSnapshot['cards'][number] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const busy = work.busy;
  const ask = (text: string) => void work.send(text, workId).catch((e) => setErr((e as Error).message));
  const answer = async (q: BookQuestion, a: string) => { try { await novelAnswer(workId, q.id, a); onRefresh(); } catch (e) { setErr((e as Error).message); } };
  const setting = async (s: { ask?: string; pace?: string }) => { try { await novelSettings(workId, s); onRefresh(); } catch (e) { setErr((e as Error).message); } };
  const openChapter = async (n: number, title: string) => {
    setReading({ title: `Chapter ${n}: ${title}`, text: null });
    try { setReading({ title: `Chapter ${n}: ${title}`, text: (await novelText(workId, n)) || 'Nothing written in this chapter yet.' }); } catch (e) { setErr((e as Error).message); setReading(null); }
  };

  if (reading || card) {
    const title = reading?.title ?? card!.name;
    const body = reading ? reading.text : `${card!.role ? `*${card!.role}*\n\n` : ''}${card!.body || 'No details yet.'}`;
    return (
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="px-3 py-2 flex items-center gap-2 border-b border-[var(--sep)]">
          <IconBtn label="Back to the book" onClick={() => { setReading(null); setCard(null); }}><ChevronLeft className="w-3.5 h-3.5" /></IconBtn>
          <span className="text-[13px] font-semibold truncate flex-1">{title}</span>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-4 selectable text-[14px] leading-relaxed">
          {body === null ? <p className="text-[13px] text-[var(--color-text-muted)]">Opening…</p> : <MarkdownLite text={body} onDark={false} />}
        </div>
      </div>
    );
  }

  const share = book.info.words ? Math.min(1, book.words / book.info.words) : 0;
  const planned = book.chapters.flatMap((c) => c.scenes);
  const open = book.questions.filter((q) => q.status === 'open' || q.status === 'assumed' || q.redo);
  const edited = book.edits.scenes.length + book.edits.cards.length;
  const byKind = Object.keys(KIND_LABEL).map((k) => [k, book.cards.filter((c) => c.kind === k)] as const).filter(([, l]) => l.length);
  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-3">
      {err && <Banner tone="error" className="mb-3">{err}</Banner>}
      <div className="mb-4 px-1">
        <p className="text-[15px] font-semibold leading-snug">{book.info.title}</p>
        <p className="text-[12px] text-[var(--color-text-muted)]">{book.info.genre} · {book.info.pov} · {book.info.tense} tense</p>
        <Progress className="mt-2.5" value={share} label="Words written" />
        <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)] tabular-nums">
          {book.words.toLocaleString()} of about {book.info.words.toLocaleString()} words
          {planned.length ? ` · ${planned.filter((s) => s.done).length} of ${planned.length} scenes` : ''}
          {book.next && book.minutesLeft !== null ? ` · ${timeLeft(book.minutesLeft)}` : ''}
        </p>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {book.next && <Btn size="sm" variant="primary" disabled={busy} icon={<Play className="w-3.5 h-3.5" />} onClick={() => ask(BOOK_ASKS.write)}>{book.words ? 'Keep writing' : 'Start writing'}</Btn>}
          {edited > 0 && <Btn size="sm" disabled={busy} icon={<SearchCheck className="w-3.5 h-3.5" />} onClick={() => ask(BOOK_ASKS.check)}>Check my edits</Btn>}
          <IconBtn label="Show the book folder" onClick={() => void revealPath(book.dir).catch((e) => setErr((e as Error).message))}><FolderOpen className="w-3.5 h-3.5" /></IconBtn>
        </div>
        {edited > 0 && <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">You changed {[book.edits.scenes.length && `${book.edits.scenes.length} scene${book.edits.scenes.length === 1 ? '' : 's'}`, book.edits.cards.length && `the card${book.edits.cards.length === 1 ? '' : 's'} for ${book.edits.cards.join(', ')}`].filter(Boolean).join(' and ')}. Lotus checks later scenes against your changes before it writes on.</p>}
      </div>

      {open.length > 0 && (
        <Section title={`Questions for you · ${open.length}`}>
          {open.map((q) => <QuestionCard key={q.id} q={q} busy={busy} onAnswer={(a) => void answer(q, a)} onRedo={() => ask(BOOK_ASKS.redo(q))} />)}
        </Section>
      )}

      <Section title="Chapters">
        {!book.chapters.length && <p className="px-1 text-[13px] text-[var(--color-text-muted)] leading-snug">No outline yet. Lotus plans the chapters with you once the characters and the world are in place.</p>}
        <ol>
          {book.chapters.map((c) => {
            const done = c.scenes.length > 0 && c.scenes.every((s) => s.done);
            const some = c.scenes.some((s) => s.done);
            const words = c.scenes.reduce((n, s) => n + s.words, 0);
            return (
              <li key={c.n}>
                <button type="button" disabled={!some} onClick={() => void openChapter(c.n, c.title)} className={cx('w-full flex items-start gap-2.5 p-2 rounded-[8px] text-left', some && 'hover:bg-[var(--hover)]')}>
                  <span className={cx('mt-0.5 w-4 h-4 rounded-full shrink-0 inline-flex items-center justify-center', done ? 'bg-[var(--c-green)] text-white' : some ? 'border-2 border-[var(--color-accent-vibrant)]' : 'border border-[var(--sep-strong,var(--sep))]')}>{done && <Check className="w-3 h-3" />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium truncate">{c.n}. {c.title}</span>
                    <span className="block text-[12px] text-[var(--color-text-muted)] truncate">
                      {c.scenes.length ? `${c.scenes.filter((s) => s.done).length} of ${c.scenes.length} scenes` : 'Scenes not planned yet'}{words ? ` · ${words.toLocaleString()} words` : ''}{c.review ? ` · review ${c.review.score}/10` : ''}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </Section>

      <Section title="Story bible">
        {!byKind.length && <p className="px-1 text-[13px] text-[var(--color-text-muted)] leading-snug">Characters, places and world rules you build with Lotus appear here. Each is a file you can open and edit in the book folder.</p>}
        {byKind.map(([k, l]) => (
          <div key={k} className="mb-2">
            <p className="px-1 text-[12px] text-[var(--color-text-muted)]">{KIND_LABEL[k]}</p>
            {l.map((c) => (
              <button key={c.name} type="button" onClick={() => setCard(c)} className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[8px] text-left hover:bg-[var(--hover)]">
                <span className="min-w-0 flex-1 text-[13px] truncate">{c.name}{c.role ? <span className="text-[var(--color-text-muted)]"> · {c.role}</span> : null}</span>
                {c.gaps > 0 && <span className="inline-flex items-center gap-1 text-[12px] text-[var(--c-orange)]" title="Lotus thinks this card still lacks something"><AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />{c.gaps}</span>}
              </button>
            ))}
          </div>
        ))}
        {!book.style && byKind.length > 0 && <p className="px-1 text-[12px] text-[var(--color-text-muted)]">No style guide yet: a sample page in your voice keeps the writing steady.</p>}
      </Section>

      {book.issues.length > 0 && (
        <Section title="Problems the checks couldn't fix">
          <ul className="px-1 space-y-1">{book.issues.map((i, k) => <li key={k} className="text-[12px] leading-snug"><span className="text-[var(--color-text-muted)]">{i.at} · </span>{i.text}</li>)}</ul>
        </Section>
      )}

      <Section title="Settings">
        <div className="px-1 space-y-2">
          <label className="block text-[12px] text-[var(--color-text-muted)]">How often Lotus asks you
            <Select className="mt-1" value={book.info.ask} onChange={(e) => void setting({ ask: e.target.value })}>
              <option value="everything">About everything</option>
              <option value="normal">At the bible, the outline and each act</option>
              <option value="big">Only about big turns</option>
            </Select>
          </label>
          <label className="block text-[12px] text-[var(--color-text-muted)]">How Lotus writes
            <Select className="mt-1" value={book.info.pace} onChange={(e) => void setting({ pace: e.target.value })}>
              <option value="book">The whole book in one go</option>
              <option value="chapter">Chapter by chapter, so I can read each one</option>
            </Select>
          </label>
        </div>
      </Section>

      {book.words > 0 && (
        <Section title="Finished book">
          <div className="px-1 flex flex-wrap gap-1.5">
            {(['Word', 'EPUB', 'PDF', 'Text'] as const).map((f) => <Btn key={f} size="sm" disabled={busy} icon={<FileDown className="w-3.5 h-3.5" />} onClick={() => ask(BOOK_ASKS.export(f === 'Text' ? 'plain text (txt)' : f))}>{f}</Btn>)}
          </div>
          <p className="mt-1.5 px-1 text-[12px] text-[var(--color-text-muted)]">The file appears under Files. For an audiobook, open the text file in Voice studio's Audiobooks.</p>
        </Section>
      )}
    </div>
  );
};

/** Shown in the Book tab of a work that has no book yet. */
export const NoBook: React.FC = () => (
  <div className="p-4 text-[13px] text-[var(--color-text-muted)] leading-snug flex gap-2"><BookOpen className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />Ask Lotus to write a novel or a story, and the book appears here: its characters, world, chapters and questions for you.</div>
);
