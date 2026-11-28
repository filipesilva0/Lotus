// The island's teleprompter (0.25). The user: "when lotus is speaking out loud, what it's saying
// appears there like lyrics in a song". Three kinds of lines go through it:
//   Lotus speaking    each sentence Lotus says (voice:say: the text and how long it takes) is cut into
//                     short lines, each timed by its share of the letters, so the bright line follows
//                     the voice
//   lyrics            timed lines from an online lyrics site, or lines Whisper heard in the music
//   a call            lines Whisper heard on a call, "You" (your mic) or "Them" (the speakers)
// Pure (no DOM), so core tests can check it.

export type Who = 'lotus' | 'song' | 'you' | 'them';
export interface PromptLine { key: string; text: string; /** When it becomes the current line (ms, Date.now() clock). */ at: number; who: Who }

/** About this many characters fit on one teleprompter line. */
export const LINE_CHARS = 34;

/** Cuts text into short lines: at sentence and clause ends first, then by words. */
export function toLines(text: string, max = LINE_CHARS): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  // Sentences and clauses, keeping their punctuation.
  const parts = clean.match(/[^.!?;:,…]+[.!?;:,…]*["')\]]*\s*/g) ?? [clean];
  const out: string[] = [];
  let cur = '';
  const flush = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };
  for (const raw of parts) {
    const part = raw.trim();
    const ends = /[.!?…]["')\]]*$/.test(part);
    if ((cur + ' ' + part).trim().length <= max) {
      cur = (cur + ' ' + part).trim();
      if (ends) flush();
      continue;
    }
    flush();
    // Too long for one line: cut into lines of about equal length, so no lone word is left at the end.
    const n = Math.ceil(part.length / max);
    const width = Math.min(max, Math.ceil(part.length / n) + 4);
    for (const w of part.split(' ')) {
      if ((cur + ' ' + w).trim().length > width && cur) flush();
      cur = (cur + ' ' + w).trim();
    }
    if (ends) flush();
  }
  flush();
  // A lone short word at the end reads badly: join it to the line before when it fits a little over.
  if (out.length > 1 && out[out.length - 1].length < 12 && out[out.length - 2].length + out[out.length - 1].length < max + 12) {
    out[out.length - 2] += ' ' + out.pop();
  }
  return out;
}

/** Lines for one thing Lotus says: `ms` long, starting at `at`, each line timed by its letters. */
export function timedLines(id: string | number, text: string, at: number, ms: number): PromptLine[] {
  const lines = toLines(text);
  const total = lines.reduce((n, l) => n + l.length, 0) || 1;
  let before = 0;
  return lines.map((l, i) => {
    const line = { key: `say-${id}-${i}`, text: l, at: at + Math.round((before / total) * ms), who: 'lotus' as const };
    before += l.length;
    return line;
  });
}

/** The line being said now: the last that has started (−1 before the first). */
export function currentLine(lines: PromptLine[], now: number): number {
  let i = -1;
  for (let k = 0; k < lines.length; k++) if (lines[k].at <= now) i = k; else break;
  return i;
}

/** Keeps the newest lines (and everything still to come), so a long call doesn't grow forever. */
export function keepRecent(lines: PromptLine[], now: number, keep = 40): PromptLine[] {
  const cur = currentLine(lines, now);
  return cur > keep ? lines.slice(cur - keep) : lines;
}

/**
 * What Whisper hears in silence or music that isn't words: "[Music]", "(upbeat music)", "♪", and the
 * phrases it is known to make up on quiet audio. Returns the line to show, or '' to skip it.
 */
export function cleanCaption(text: string): string {
  let t = text.replace(/\[[^\]]*\]|\([^)]*\)|♪+|🎵/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(t)) return '';
  const made = /^(thanks? (you )?(so much )?for watching[.!]?|thank you[.!]?|you|bye[.!]?|please subscribe[.!]?|subtitles by .*|transcribed by .*|\.+)$/i;
  if (made.test(t)) return '';
  t = t.replace(/^[-–—\s]+/, '');
  return t;
}

/** Plain text of a transcript, one line per turn, for saving: "You: …", "Them: …". */
export function transcriptText(lines: PromptLine[], title: string, started: number): string {
  const head = `${title}\n${new Date(started).toLocaleString()}\n\n`;
  const body: string[] = [];
  let last: Who | null = null;
  for (const l of lines) {
    const who = l.who === 'you' ? 'You' : l.who === 'them' ? 'Them' : '';
    if (who && l.who !== last) body.push(`${who}: ${l.text}`);
    else if (body.length) body[body.length - 1] += ` ${l.text}`;
    else body.push(l.text);
    last = l.who;
  }
  return head + body.join('\n') + '\n';
}
