// Audiobooks (0.32): a long text read aloud chapter by chapter. Each part is saved as soon as it is
// made, so a stopped book (or a closed Lotus) carries on where it stopped. Finished chapters are
// joined into one file each; "Save Whole Book" joins the chapters into one WAV with a chapter list.
// Books are kept in `lotus.voice.books.v1`; their audio is in Lotus Studio/Audio.

import { useSyncExternalStore } from 'react';
import { kv } from '../lib/store';
import { uid } from '../lib/persist';
import { reportActivity } from '../lib/bus';
import { deleteMedia, loadMedia, saveMedia } from '../lib/core';
import { tagWav } from '../lib/wavTag';
import { joinClips } from './render';
import { chunkText, type VoiceOption } from './studio';
import { chapterMarks, concatWavs, splitChapters, speakSeconds, wavSeconds, type Delivery } from './studio2';
import { speakWith } from './useStudio';

export const BOOKS_KEY = 'lotus.voice.books.v1';
export const BOOKS_EVENT = 'lotus-voice-books';

export interface BookChapter {
  title: string;
  text: string;
  /** The text in parts the engine handles well. */
  parts: string[];
  /** Audio of each part made so far (media paths), in order. */
  done: string[];
  /** The whole chapter once every part is made. */
  clip?: string;
  seconds?: number;
}

export interface Book {
  id: string;
  name: string;
  voiceId: string;
  voiceName: string;
  delivery?: Partial<Delivery>;
  chapters: BookChapter[];
  state: 'waiting' | 'making' | 'stopped' | 'done' | 'error';
  error?: string;
  created: number;
  updated: number;
}

const read = (): Book[] => { try { return JSON.parse(kv.getItem(BOOKS_KEY) || '[]') as Book[]; } catch { return []; } };
let books: Book[] = read();
const subs = new Set<() => void>();
const write = (next: Book[]) => { books = next; kv.setItem(BOOKS_KEY, JSON.stringify(next.slice(0, 60))); subs.forEach((f) => f()); window.dispatchEvent(new Event(BOOKS_EVENT)); };
const patch = (id: string, fn: (b: Book) => Book) => write(books.map((b) => (b.id === id ? { ...fn(b), updated: Date.now() } : b)));
export const bookById = (id: string) => books.find((b) => b.id === id) ?? null;

export function useBooks(): Book[] {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => books, () => books);
}

/** A book from a long text: its chapters (or parts), ready to be made. */
export function newBook(text: string, o: { name?: string; voice: VoiceOption; delivery?: Partial<Delivery> }): Book {
  const chapters = splitChapters(text).map((c): BookChapter => ({ title: c.title, text: c.text, parts: chunkText(c.text, 600), done: [] }));
  const first = text.trim().split('\n')[0].replace(/^#+\s*/, '').trim();
  const b: Book = { id: uid('book'), name: (o.name || first || 'Audiobook').slice(0, 60), voiceId: o.voice.id, voiceName: o.voice.name, delivery: o.delivery, chapters, state: 'waiting', created: Date.now(), updated: Date.now() };
  write([b, ...books]);
  return b;
}

/** How far a book is: parts made of all parts, and roughly how long it will be. */
export function bookProgress(b: Book): { made: number; total: number; minutes: number } {
  const total = b.chapters.reduce((s, c) => s + c.parts.length, 0);
  const made = b.chapters.reduce((s, c) => s + (c.clip ? c.parts.length : c.done.length), 0);
  return { made, total, minutes: Math.max(1, Math.round(b.chapters.reduce((s, c) => s + (c.seconds ?? speakSeconds(c.text)), 0) / 60)) };
}

let running: { id: string; ctrl: AbortController } | null = null;
export const makingBook = () => running?.id ?? null;
export const stopBook = () => running?.ctrl.abort();

/** Makes (or carries on making) a book with a voice. One book at a time. */
export function makeBook(id: string, voice: VoiceOption): void {
  if (running) { if (running.id !== id) patch(id, (b) => ({ ...b, state: 'waiting' })); return; }
  const ctrl = new AbortController();
  running = { id, ctrl };
  const activity = `book-${id}`;
  patch(id, (b) => ({ ...b, state: 'making', error: undefined }));
  void (async () => {
    try {
      for (let ci = 0; ; ci++) {
        const b = bookById(id);
        if (!b || ci >= b.chapters.length) break;
        const ch = b.chapters[ci];
        if (ch.clip) continue;
        for (let pi = ch.done.length; pi < ch.parts.length; pi++) {
          if (ctrl.signal.aborted) throw new DOMException('Stopped', 'AbortError');
          const r = await speakWith(voice, ch.parts[pi], { delivery: b.delivery ?? null, signal: ctrl.signal });
          patch(id, (x) => ({ ...x, chapters: x.chapters.map((c, k) => (k === ci ? { ...c, done: [...c.done, r.path] } : c)) }));
          const p = bookProgress(bookById(id)!);
          reportActivity({ id: activity, kind: 'voice', label: `Audiobook ${p.made}/${p.total}`, progress: p.made / Math.max(1, p.total) });
        }
        // Every part of the chapter is made: one file for the chapter, the parts are thrown away.
        const cur = bookById(id)!.chapters[ci];
        const blobs = await Promise.all(cur.done.map((d) => loadMedia(d)));
        let wav: Blob;
        try { wav = new Blob([tagWav(concatWavs(await Promise.all(blobs.map(async (x) => new Uint8Array(await x.arrayBuffer()))), 0.3)) as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }); }
        catch { wav = await joinClips(blobs, 0.3); }
        const saved = await saveMedia(wav, `${bookById(id)!.name} - ${cur.title}`.slice(0, 60));
        const seconds = wavSeconds(new Uint8Array(await wav.arrayBuffer()));
        patch(id, (x) => ({ ...x, chapters: x.chapters.map((c, k) => (k === ci ? { ...c, clip: saved.path, seconds, done: [] } : c)) }));
        for (const d of cur.done) void deleteMedia(d).catch(() => undefined);
      }
      patch(id, (b) => ({ ...b, state: 'done' }));
      reportActivity({ id: activity, kind: 'voice', label: 'Audiobook ready', done: true });
    } catch (e) {
      const stopped = ctrl.signal.aborted;
      patch(id, (b) => ({ ...b, state: stopped ? 'stopped' : 'error', error: stopped ? undefined : (e as Error).message }));
      reportActivity({ id: activity, kind: 'voice', label: 'Audiobook', done: true });
    } finally {
      running = null;
      // The next book that was waiting starts on its own (with the voice it was made with).
      const next = books.find((b) => b.state === 'waiting' && b.id !== id);
      if (next && !ctrl.signal.aborted) window.dispatchEvent(new CustomEvent(BOOKS_EVENT, { detail: { next: next.id } }));
    }
  })();
}

/** One WAV for the whole book and its chapter list ("0:00 Chapter 1"), for players and YouTube. */
export async function wholeBook(id: string): Promise<{ wav: Blob; marks: string }> {
  const b = bookById(id);
  const ready = b?.chapters.filter((c) => c.clip) ?? [];
  if (!b || !ready.length) throw new Error('No chapter is ready yet.');
  const bytes = await Promise.all(ready.map(async (c) => new Uint8Array(await (await loadMedia(c.clip!)).arrayBuffer())));
  const wav = new Blob([tagWav(concatWavs(bytes, 1.2)) as Uint8Array<ArrayBuffer>], { type: 'audio/wav' });
  return { wav, marks: chapterMarks(ready.map((c, i) => ({ title: c.title, seconds: wavSeconds(bytes[i]) })), 1.2) };
}

/** Takes a book off the list (its audio stays until `deleteBookAudio`, so Undo can put it back). */
export function removeBook(id: string): Book | null {
  const b = bookById(id);
  if (!b) return null;
  if (running?.id === id) running.ctrl.abort();
  write(books.filter((x) => x.id !== id));
  return b;
}
export function deleteBookAudio(b: Book) { for (const c of b.chapters) { if (c.clip) void deleteMedia(c.clip).catch(() => undefined); for (const d of c.done) void deleteMedia(d).catch(() => undefined); } }
export function restoreBook(b: Book) { write([b, ...books.filter((x) => x.id !== b.id)]); }
export function renameBook(id: string, name: string) { patch(id, (b) => ({ ...b, name })); }
/** After a restart, a book that was being made shows as stopped (it carries on with Resume). */
export function settleBooks() { if (!running && books.some((b) => b.state === 'making')) write(books.map((b) => (b.state === 'making' ? { ...b, state: 'stopped' } : b))); }
