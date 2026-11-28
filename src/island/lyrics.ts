// Lyrics for what's playing (0.25). Two ways, picked in Settings → Island → Lyrics:
//   listen  Whisper listens to the music on this PC and writes down the words it hears (live.ts).
//           Private and offline; good on clear vocals, rough on loud mixes.
//   online  first asks LRCLIB (lrclib.net, free and open, no account) for the song's timed lyrics,
//           sending only the song's title, artist and length; listens when it has none.
// The pure parts (parseLrc, lyricLines) are in lrc.ts, checked by the core tests.

import { http } from '../lib/http';

import { parseLrc, type LrcLine } from './lrc';
export type { LyricsMode, LrcLine } from './lrc';
export { parseLrc, lyricLines } from './lrc';

const cache = new Map<string, LrcLine[] | null>();
/** Timed lyrics from LRCLIB, or null when it has none (or can't be reached). */
export async function fetchLyrics(title: string, artist: string, lengthMs?: number | null): Promise<LrcLine[] | null> {
  const k = `${artist}\u0000${title}`;
  if (cache.has(k)) return cache.get(k)!;
  const q = new URLSearchParams({ track_name: title, artist_name: artist });
  if (lengthMs) q.set('duration', String(Math.round(lengthMs / 1000)));
  let lines: LrcLine[] | null = null;
  try {
    const res = await http(`https://lrclib.net/api/get?${q}`, { headers: { 'Lrclib-Client': 'Lotus desktop app' } });
    if (res.ok) {
      const j = await res.json() as { syncedLyrics?: string | null; instrumental?: boolean };
      lines = j.syncedLyrics ? parseLrc(j.syncedLyrics) : null;
      if (lines && !lines.length) lines = null;
    }
  } catch { lines = null; }
  cache.set(k, lines);
  return lines;
}
