// Timed lyrics (LRC: "[01:02.50] words") for the island's teleprompter (0.25). Pure, so core tests can check it.
import type { PromptLine } from './teleprompter';

export type LyricsMode = 'off' | 'listen' | 'online';
export interface LrcLine { t: number; text: string }

/** "[01:02.50] words" → { t: 62500, text: "words" }. Lines without a time and empty lines are left out. */
export function parseLrc(lrc: string): LrcLine[] {
  const out: LrcLine[] = [];
  for (const row of lrc.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const text = row.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) continue;
    for (const m of stamps) {
      const frac = m[3] ? Number(m[3].padEnd(3, '0')) : 0;
      out.push({ t: Number(m[1]) * 60_000 + Number(m[2]) * 1000 + frac, text });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Timed lyrics as teleprompter lines, for a song `positionMs` in at `now`. */
export function lyricLines(lrc: LrcLine[], positionMs: number, now: number, song: string): PromptLine[] {
  return lrc.map((l, i) => ({ key: `lrc-${song}-${i}`, text: l.text, at: now - positionMs + l.t, who: 'song' as const }));
}

