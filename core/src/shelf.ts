// The island's shelf (0.23): files you drop on the island are kept in "Lotus Studio/Shelf" until you
// remove them, and the island can turn them into other formats with FFmpeg.
//
//   POST   /v1/shelf?name=        raw bytes → ShelfItem (name made unique: "notes (2).pdf")
//   GET    /v1/shelf              { items: ShelfItem[] } newest first
//   GET    /v1/shelf/<name>       the file
//   DELETE /v1/shelf/<name>
//   rpc shelf_convert { name, to } → ShelfItem (the new file, also on the shelf)
//   rpc calendar_fetch { url }     → { events: CalendarEvent[] } from a private calendar address (.ics)

import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { mimeFor } from './media';
import type { VideoTools } from './video/run';
import { encodersOf, probe, runProgram } from './video/run';
import { ENCODERS, progressSeconds, type Encoder } from './video/ffmpeg';

export interface ShelfItem { name: string; bytes: number; added: number; mime: string }
import { shelfTargets, type ShelfTarget } from '../../src/island/shelfRules';
export { shelfTargets, type ShelfTarget };

export const SHELF_DIR = 'Shelf';
export const MAX_SHELF_FILE = 2 * 1024 ** 3;


/** A safe file name: no folders, no characters Windows refuses, no leading dots. Null if nothing is left. */
export function shelfName(raw: string): string | null {
  const n = basename(String(raw ?? '').replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"|?*]/g, '').trim().replace(/^\.+/, '').slice(0, 140);
  return n || null;
}

/** "clip.mp4" → "clip (2).mp4" while the name is taken. */
export function uniqueName(name: string, taken: (n: string) => boolean): string {
  if (!taken(name)) return name;
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; i < 1000; i++) { const n = `${stem} (${i})${ext}`; if (!taken(n)) return n; }
  return `${stem} ${Date.now()}${ext}`;
}

const X264 = ENCODERS.find((e) => e.name === 'libx264')!;

/**
 * FFmpeg arguments for one conversion. GIF: 12 fps, 480 px wide, its own palette so colours stay clean.
 * 0.26: MP4 uses the encoder this PC has (`enc`): the FFmpeg Lotus installs is the LGPL build, which has
 * no libx264, so 0.23's MP4 failed there; NVIDIA, Intel, AMD, Windows' own or OpenH264 are tried instead.
 * `-stats` prints "time=" lines, which become the progress on the island.
 */
export function convertArgs(input: string, out: string, to: ShelfTarget, enc: Encoder = X264): string[] {
  const base = ['-y', '-v', 'error', '-stats', '-i', input];
  const even = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  switch (to) {
    case 'mp4': return [...base, ...enc.args, '-vf', even, ...enc.audio, '-movflags', '+faststart', out];
    // At most 1280 px wide (720p for a landscape video) and 30 frames a second: a much smaller file to send.
    case 'small': return [...base, ...enc.args, '-vf', "scale='min(1280,iw)':-2,fps=30", '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', out];
    case 'webm': return [...base, '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '33', '-deadline', 'realtime', '-cpu-used', '6', '-row-mt', '1', '-pix_fmt', 'yuv420p', '-vf', even, '-c:a', 'libopus', '-b:a', '128k', out];
    case 'gif': return [...base, '-vf', 'fps=12,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse', '-loop', '0', out];
    case 'mp3': return [...base, '-vn', '-c:a', 'libmp3lame', '-q:a', '3', out];
    case 'm4a': return [...base, '-vn', '-c:a', 'aac', '-b:a', '192k', out];
    case 'wav': return [...base, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out];
    // Pictures: one frame (the first one of a GIF).
    case 'png': return [...base, '-frames:v', '1', out];
    case 'jpg': return [...base, '-frames:v', '1', '-q:v', '2', '-pix_fmt', 'yuvj420p', out];
    case 'webp': return [...base, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '85', out];
  }
}

/** The file a conversion makes: "talk.mov" → "talk.mp4"; a smaller copy → "talk (smaller).mp4". */
export const convertedName = (name: string, to: ShelfTarget): string => {
  const stem = name.slice(0, name.length - extname(name).length);
  return to === 'small' ? `${stem} (smaller).mp4` : `${stem}.${to}`;
};

/** MP4 encoders to try, best first (only ones that make .mp4 files). */
export const mp4Encoders = (have: Encoder[]): Encoder[] => have.filter((e) => e.container === 'mp4');

/** "time=" seconds → 0..1 of the whole file (null when its length is unknown). */
export const convertProgress = (line: string, total: number): number | null => {
  const s = progressSeconds(line);
  return s === null || !(total > 0) ? null : Math.max(0, Math.min(0.99, s / total));
};

export class Shelf {
  constructor(private studio: string) {}

  dir(): string { const d = join(this.studio, SHELF_DIR); mkdirSync(d, { recursive: true }); return d; }

  /** The full path of a file on the shelf, or null when the name is unsafe or the file is gone. */
  path(name: string): string | null {
    const n = shelfName(name);
    if (!n || n !== name) return null;
    const p = join(this.dir(), n);
    return existsSync(p) && statSync(p).isFile() ? p : null;
  }

  private item(name: string): ShelfItem {
    const s = statSync(join(this.dir(), name));
    return { name, bytes: s.size, added: s.mtimeMs, mime: mimeFor(name) };
  }

  list(): ShelfItem[] {
    return readdirSync(this.dir()).filter((n) => !n.startsWith('.') && statSync(join(this.dir(), n)).isFile())
      .map((n) => this.item(n)).sort((a, b) => b.added - a.added);
  }

  async save(body: ReadableStream<Uint8Array> | ArrayBuffer | Blob, raw: string): Promise<ShelfItem> {
    const safe = shelfName(raw) ?? 'file';
    const name = uniqueName(safe, (n) => existsSync(join(this.dir(), n)));
    await Bun.write(join(this.dir(), name), new Response(body));
    return this.item(name);
  }

  remove(name: string): void { const p = this.path(name); if (p) unlinkSync(p); }

  async convert(t: VideoTools, name: string, to: ShelfTarget, signal?: AbortSignal, onProgress?: (p: number) => void): Promise<ShelfItem> {
    const input = this.path(name);
    if (!input) throw new Error(`${name} is no longer on the shelf.`);
    if (!shelfTargets(name).includes(to)) throw new Error(`Lotus can't turn ${name} into ${to.toUpperCase()}.`);
    const outName = uniqueName(convertedName(name, to), (n) => existsSync(join(this.dir(), n)));
    const out = join(this.dir(), outName);
    // How long it is, so "time=" lines can become a percentage (pictures need none).
    let total = 0;
    if (!['png', 'jpg', 'webp'].includes(to)) { try { total = (await probe(t, input, signal)).duration; } catch { /* no progress then */ } }
    const onLine = (l: string) => { const p = convertProgress(l, total); if (p !== null) onProgress?.(p); };
    const drop = () => { try { if (existsSync(out)) unlinkSync(out); } catch { /* in use */ } };
    if (to !== 'mp4' && to !== 'small') {
      try { await runProgram(t.ffmpeg, convertArgs(input, out, to), { signal, onLine }); }
      catch (e) { drop(); throw e; }
      return this.item(outName);
    }
    const encs = mp4Encoders(await encodersOf(t.ffmpeg).catch(() => [] as Encoder[]));
    if (!encs.length) throw new Error('This FFmpeg can\'t make MP4 videos. Install Lotus\'s FFmpeg in Settings → Models.');
    let last: Error | null = null;
    // A hardware encoder can be listed and still fail (old driver, busy): try the next one.
    for (const enc of encs.slice(0, 4)) {
      try { await runProgram(t.ffmpeg, convertArgs(input, out, to, enc), { signal, onLine }); return this.item(outName); }
      catch (e) { drop(); if ((e as Error).name === 'AbortError') throw e; last = e as Error; }
    }
    throw last ?? new Error('FFmpeg could not make the video.');
  }
}

// ── Calendar (idea 7: "next up") ────────────────────────────────────────────

export interface CalendarEvent { title: string; start: number; end: number | null; join: string | null; allDay: boolean }

/** Video-call links in a meeting's text: Zoom, Google Meet, Teams, Webex. */
export function joinLink(text: string): string | null {
  const m = /https:\/\/(?:[\w-]+\.)?(?:zoom\.us\/(?:j|my|w)\/[^\s"<>\\]+|meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}|teams\.microsoft\.com\/l\/meetup-join\/[^\s"<>\\]+|teams\.live\.com\/meet\/[^\s"<>\\]+|[\w-]+\.webex\.com\/[^\s"<>\\]+)/i.exec(text);
  return m ? m[0].replace(/[),.;]+$/, '') : null;
}

/** "20261123T091500Z", "20261123T091500" (local), "20261123" (all day) → ms. */
function icsTime(v: string): { at: number; allDay: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined) return { at: new Date(+y, +mo - 1, +d).getTime(), allDay: true };
  return { at: z ? Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) : new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime(), allDay: false };
}

const unescapeIcs = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

/**
 * Events from an .ics file that start between `from` and `to`. Lines folded with a leading space are
 * joined first. Repeating events (RRULE) are skipped except their first time: enough for "next up"
 * from a private calendar address, which lists upcoming instances on their own in Google and Outlook.
 * Times with a TZID are read as local time.
 */
export function parseIcs(text: string, from: number, to: number): CalendarEvent[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out: CalendarEvent[] = [];
  let ev: Record<string, string> | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { ev = {}; continue; }
    if (line === 'END:VEVENT') {
      if (ev && ev.DTSTART && (ev.STATUS ?? '').toUpperCase() !== 'CANCELLED') {
        const st = icsTime(ev.DTSTART);
        const en = ev.DTEND ? icsTime(ev.DTEND) : null;
        if (st && st.at >= from - (en ? Math.max(0, en.at - st.at) : 0) && st.at <= to) {
          out.push({ title: unescapeIcs(ev.SUMMARY ?? 'Busy'), start: st.at, end: en?.at ?? null, allDay: st.allDay, join: joinLink(`${ev.LOCATION ?? ''} ${ev.URL ?? ''} ${unescapeIcs(ev.DESCRIPTION ?? '')} ${ev['X-GOOGLE-CONFERENCE'] ?? ''}`) });
        }
      }
      ev = null; continue;
    }
    if (!ev) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).split(';')[0].toUpperCase();
    if (!(key in ev)) ev[key] = line.slice(i + 1);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Only https calendar addresses (webcal:// is the same thing). */
export function calendarUrl(raw: string): string | null {
  const u = String(raw ?? '').trim().replace(/^webcal:\/\//i, 'https://');
  try { const p = new URL(u); return p.protocol === 'https:' ? p.toString() : null; } catch { return null; }
}

export async function fetchCalendar(raw: string, fetcher: typeof fetch, now = Date.now()): Promise<CalendarEvent[]> {
  const url = calendarUrl(raw);
  if (!url) throw new Error('That calendar address should start with https:// or webcal://.');
  const r = await fetcher(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`The calendar address answered ${r.status}. Copy the private address again from your calendar's settings.`);
  const text = await r.text();
  if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('That address is not a calendar (.ics) file.');
  return parseIcs(text, now, now + 36 * 3600e3).slice(0, 20);
}
