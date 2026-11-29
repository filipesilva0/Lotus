// Audiobooks (0.32): a long text read chapter by chapter, with progress, Stop and Resume, and one
// file for the whole book with a chapter list. The work runs in voice/audiobook.ts.

import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Download, FileText, Play, Square, Trash2 } from 'lucide-react';
import { Banner, Btn, Empty, IconBtn, Progress, Select, TextArea, cx } from '../../common/ui';
import { ClipAudio } from './parts';
import { DeliveryPanel } from './Studio2Parts';
import { downloadBlob } from '../../../lib/audio';
import { offerUndo } from '../../common/Alerts';
import { clock } from '../../../voice/studio';
import { splitChapters, speakSeconds, type Delivery } from '../../../voice/studio2';
import { BOOKS_EVENT, bookById, bookProgress, deleteBookAudio, makeBook, makingBook, newBook, removeBook, renameBook, restoreBook, settleBooks, stopBook, useBooks, wholeBook } from '../../../voice/audiobook';
import { Studio } from '../../../voice/useStudio';

const safe = (n: string) => n.replace(/[^\w\- ]+/g, '').trim() || 'audiobook';

/** Starts the book that was waiting when another one finished (it needs the voice options). */
export function useBookQueue(studio: Studio) {
  const opts = useRef(studio.options); opts.current = studio.options;
  useEffect(() => {
    settleBooks();
    const on = (e: Event) => {
      const next = (e as CustomEvent<{ next?: string }>).detail?.next;
      const b = next ? bookById(next) : null;
      const v = b ? opts.current.find((o) => o.id === b.voiceId && o.ready) : null;
      if (b && v) makeBook(b.id, v);
    };
    window.addEventListener(BOOKS_EVENT, on);
    return () => window.removeEventListener(BOOKS_EVENT, on);
  }, []);
}

/** A new book from pasted text or a file. */
export const NewBook: React.FC<{ studio: Studio; initial?: string; onMade: (id: string) => void }> = ({ studio, initial, onMade }) => {
  const [text, setText] = useState(initial ?? '');
  const [voiceId, setVoiceId] = useState(studio.voice?.id ?? '');
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const chapters = splitChapters(text);
  const voice = studio.options.find((o) => o.id === voiceId && o.ready) ?? studio.voice;
  const start = () => {
    if (!voice || !text.trim()) return;
    const b = newBook(text, { voice, delivery: delivery ?? undefined });
    makeBook(b.id, voice);
    onMade(b.id);
  };
  return (
    <div className="max-w-[760px] mx-auto px-6 py-8 space-y-5">
      <div>
        <h2 className="text-[18px] font-semibold">Make an Audiobook</h2>
        <p className="text-[13px] text-[var(--color-text-muted)] mt-1">Paste a book, a long article or your notes. Lotus finds the chapters (“# Title”, “Chapter 3”…), reads each one aloud and saves it as it goes, so you can stop and carry on later.</p>
      </div>
      <div className="flex gap-2 items-center">
        <input ref={file} type="file" accept=".txt,.md,text/plain,text/markdown" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); e.target.value = ''; }} />
        <Btn size="sm" icon={<FileText className="w-3.5 h-3.5" />} onClick={() => file.current?.click()}>Open a Text File</Btn>
        <span className="flex-1" />
        {text.trim() && <span className="text-[12px] text-[var(--color-text-muted)] tabular-nums">{chapters.length} chapter{chapters.length === 1 ? '' : 's'} · about {clock(speakSeconds(text, voice?.speed ?? 1))} of speech</span>}
      </div>
      <TextArea rows={12} value={text} onChange={(e) => setText(e.target.value)} aria-label="Book text" placeholder={'# Chapter One\nIt was a bright cold day in April…\n\n# Chapter Two\n…'} />
      {chapters.length > 1 && <ol className="text-[12px] text-[var(--color-text-muted)] columns-2 gap-6 list-decimal pl-5">{chapters.slice(0, 40).map((c, i) => <li key={i} className="truncate">{c.title}</li>)}{chapters.length > 40 && <li>…and {chapters.length - 40} more</li>}</ol>}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div><h3 className="text-[13px] font-semibold mb-2">Voice</h3>
          <Select aria-label="Voice for the book" value={voice?.id ?? ''} onChange={(e) => setVoiceId(e.target.value)}>{studio.options.map((o) => <option key={o.id} value={o.id} disabled={!o.ready}>{o.name}</option>)}</Select>
          <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">The voice’s own effects are used. Tip: the Audiobook effect evens out the sound.</p>
        </div>
        <div><h3 className="text-[13px] font-semibold mb-2">Delivery</h3><DeliveryPanel value={delivery ?? voice?.delivery as Partial<Delivery> | undefined} onChange={setDelivery} compact /></div>
      </div>
      <Btn variant="primary" disabled={!voice || !text.trim()} icon={<BookOpen className="w-3.5 h-3.5" />} onClick={start}>Make the Audiobook</Btn>
    </div>
  );
};

/** One book: progress, chapters to play, Stop/Resume, save. */
export const BookView: React.FC<{ studio: Studio; id: string; onGone: () => void }> = ({ studio, id, onGone }) => {
  const books = useBooks();
  const b = books.find((x) => x.id === id);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!b) return <Empty className="h-full" icon={<BookOpen />} title="That book is gone" body="It may have been deleted." />;
  const p = bookProgress(b);
  const voice = studio.options.find((o) => o.id === b.voiceId);
  const live = makingBook() === b.id;
  const saveAll = async () => {
    setBusy(true); setErr(null);
    try { const r = await wholeBook(b.id); downloadBlob(r.wav, `${safe(b.name)}.wav`); downloadBlob(new Blob([r.marks], { type: 'text/plain' }), `${safe(b.name)} - chapters.txt`); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const remove = () => {
    const gone = removeBook(b.id);
    onGone();
    if (gone) offerUndo('Audiobook deleted', () => restoreBook(gone), () => deleteBookAudio(gone));
  };
  return (
    <div className="max-w-[760px] mx-auto px-6 py-6 space-y-5">
      <div className="flex items-center gap-2">
        <input value={b.name} onChange={(e) => renameBook(b.id, e.target.value)} aria-label="Book name" className="flex-1 min-w-0 bg-transparent text-[18px] font-semibold focus:outline-none rounded-[6px] focus-visible:shadow-[0_0_0_2px_var(--color-accent-fill)]" />
        {live ? <Btn icon={<Square className="w-3.5 h-3.5" fill="currentColor" />} onClick={stopBook}>Stop</Btn>
          : b.state !== 'done' && <Btn variant="primary" disabled={!voice?.ready} icon={<Play className="w-3.5 h-3.5" />} onClick={() => voice && makeBook(b.id, voice)}>{p.made ? 'Resume' : 'Start'}</Btn>}
        <Btn disabled={!b.chapters.some((c) => c.clip)} loading={busy} icon={<Download className="w-3.5 h-3.5" />} onClick={() => void saveAll()}>Save Whole Book</Btn>
        <IconBtn label="Delete audiobook" className="hover:!text-[var(--c-red)]" onClick={remove}><Trash2 className="w-4 h-4" /></IconBtn>
      </div>
      <div role="status">
        <p className="text-[12px] text-[var(--color-text-muted)] mb-1.5">{b.voiceName} · {b.chapters.length} chapter{b.chapters.length === 1 ? '' : 's'} · {b.state === 'done' ? 'ready' : b.state === 'waiting' ? 'waiting for the book before it' : b.state === 'stopped' ? 'stopped; Resume carries on where it stopped' : b.state === 'error' ? 'stopped by a problem' : `making part ${Math.min(p.made + 1, p.total)} of ${p.total}`}</p>
        {b.state !== 'done' && <Progress label="Audiobook" value={p.total ? p.made / p.total : null} />}
      </div>
      {!voice?.ready && b.state !== 'done' && <Banner tone="warn">The voice this book was started with isn’t available now{voice?.why ? `: ${voice.why}` : '.'}</Banner>}
      {(err || b.error) && <Banner tone="error">{err || b.error}</Banner>}
      <ol className="space-y-2">
        {b.chapters.map((c, i) => (
          <li key={i} className={cx('rounded-[12px] p-3 shadow-[0_0_0_0.5px_var(--sep)] bg-[var(--color-bg-card)]', !c.clip && 'opacity-80')}>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-[13px] font-medium flex-1 truncate">{i + 1}. {c.title}</span>
              <span className="text-[12px] tabular-nums text-[var(--color-text-muted)]">{c.clip ? clock(c.seconds ?? 0) : c.done.length ? `${c.done.length} of ${c.parts.length} parts` : `about ${clock(speakSeconds(c.text, voice?.speed ?? 1))}`}</span>
            </div>
            {c.clip ? <ClipAudio path={c.clip} /> : <p className="text-[12px] text-[var(--color-text-muted)] line-clamp-2">{c.text}</p>}
          </li>
        ))}
      </ol>
      <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">Save Whole Book gives one WAV file and a chapter list (“0:00 Chapter 1”) that YouTube and most podcast tools read. Each chapter is also in Lotus Studio/Audio.</p>
    </div>
  );
};
