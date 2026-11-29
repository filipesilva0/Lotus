// 0.33: "do this at 6 pm" from chat. Reads a time the way people (and models) write it, in local time:
//   "6 pm", "at 18:00", "tonight", "tomorrow at 9", "tomorrow morning", "friday 10am", "next monday 9:00",
//   "in 20 minutes", "in 2 hours", "in 3 days", "noon", "2026-12-01 14:30", "1 Dec 9am", "Dec 1 at 9".
// A time that already passed today means tomorrow. Pure and unit-tested (core/test/v033-agents.test.ts).

const DAYS: Record<string, number> = { sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6 };
const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const PARTS: Record<string, [number, number]> = { morning: [9, 0], noon: [12, 0], midday: [12, 0], lunchtime: [12, 30], afternoon: [15, 0], evening: [18, 0], tonight: [20, 0], night: [21, 0], midnight: [0, 0] };

export type When = { at: Date } | { error: string };

/** The time in a phrase, or why it can't be read. `now` is local time. */
export function parseWhen(raw: string, now = new Date()): When {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').replace(/\b(at|on|by|around|about)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return { error: 'Say when, for example "6 pm", "tomorrow at 9" or "in 30 minutes".' };

  // ISO / numeric dates: 2026-12-01 14:30, 2026-12-01T14:30
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2}):(\d{2}))?/.exec(s);
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), iso[4] ? Number(iso[4]) : 9, iso[5] ? Number(iso[5]) : 0);
    return d.getTime() > now.getTime() ? { at: d } : { error: `${raw} has already passed.` };
  }

  // in 20 minutes / in 2 hours / in 3 days / in half an hour
  const rel = /\bin (\d+|an?|half an?) ?(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?)\b/.exec(s);
  if (rel) {
    const n = /half/.test(rel[1]) ? 0.5 : /^an?$/.test(rel[1]) ? 1 : Number(rel[1]);
    const u = rel[2][0] === 'm' ? 60_000 : rel[2][0] === 'h' ? 3_600_000 : rel[2][0] === 'w' ? 7 * 86_400_000 : 86_400_000;
    let at = new Date(now.getTime() + n * u);
    // "in 3 days at 10am": the day from "in", the time from the rest
    const t = timeOf(s.replace(rel[0], ''));
    if (t && u >= 86_400_000) at = new Date(at.getFullYear(), at.getMonth(), at.getDate(), t[0], t[1]);
    if (n <= 0 || n > 3650) return { error: `“${raw}” is too far away.` };
    return { at };
  }

  let day: Date | null = null;
  let dayNamed = false;
  if (/\b(today|tonight|this (morning|afternoon|evening))\b/.test(s)) { day = startOf(now); dayNamed = true; }
  if (/\btomorrow|tmrw|tmr\b/.test(s)) { day = addDays(startOf(now), 1); dayNamed = true; }
  if (/\bday after tomorrow\b/.test(s)) { day = addDays(startOf(now), 2); dayNamed = true; }
  const wd = Object.keys(DAYS).find((k) => new RegExp(`\\b${k}\\b`).test(s));
  if (wd && !day) {
    let diff = (DAYS[wd] - now.getDay() + 7) % 7;
    if (/\bnext\b/.test(s) && diff === 0) diff = 7;
    day = addDays(startOf(now), diff);
    dayNamed = true;
  }
  // 1 dec / dec 1 / december 1st
  const md = /\b(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,9})\b/.exec(s) ?? null;
  const dm = /\b([a-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)?\b/.exec(s) ?? null;
  let monthText = '\u0000';
  for (const [mon, dd, whole] of [md ? [md[2], md[1], md[0]] : null, dm ? [dm[1], dm[2], dm[0]] : null].filter(Boolean) as [string, string, string][]) {
    const m = MONTHS[mon.slice(0, 4)] ?? MONTHS[mon.slice(0, 3)];
    if (m === undefined || !/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(mon)) continue;
    let d = new Date(now.getFullYear(), m, Number(dd));
    if (d.getTime() < startOf(now).getTime()) d = new Date(now.getFullYear() + 1, m, Number(dd));
    day = d; dayNamed = true; monthText = whole; break;
  }

  const t = timeOf(s.replace(monthText, ''));
  if (!t && !day) return { error: `Lotus can't read the time in “${raw}”. Say it like "6 pm", "tomorrow at 9" or "in 30 minutes".` };
  const [hh, mm] = t ?? [9, 0];
  const base = day ?? startOf(now);
  let at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hh, mm);
  if (at.getTime() <= now.getTime()) {
    if (dayNamed) return { error: `${raw} has already passed.` };
    at = addDays(at, 1); // "6 pm" after 6 pm → tomorrow
  }
  return { at };
}

/** [hours, minutes] from "6pm", "6:30 pm", "18:00", "18h", "noon", "morning"; null without a time. */
function timeOf(s: string): [number, number] | null {
  const ap = /\b(\d{1,2})(?::(\d{2}))? ?(am|pm|a m|p m)\b/.exec(s);
  if (ap) {
    let h = Number(ap[1]);
    const m = ap[2] ? Number(ap[2]) : 0;
    if (h < 1 || h > 12 || m > 59) return null;
    const pm = ap[3].startsWith('p');
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
    return [h, m];
  }
  const hm = /\b(\d{1,2})[:h](\d{2})\b/.exec(s) ?? /\b(\d{1,2})h\b/.exec(s);
  if (hm) {
    const h = Number(hm[1]), m = hm[2] ? Number(hm[2]) : 0;
    return h <= 23 && m <= 59 ? [h, m] : null;
  }
  const part = Object.keys(PARTS).find((k) => new RegExp(`\\b${k}\\b`).test(s));
  if (part) return PARTS[part];
  // "tomorrow at 9", "friday 10": a bare hour (1-12 read as the next one that makes sense: 9 → 09:00, 6 → 18:00)
  const bare = /(?:^|\s)(\d{1,2})(?:\s|$)/.exec(s);
  if (bare) {
    const h = Number(bare[1]);
    if (h > 23) return null;
    return [h >= 1 && h <= 6 ? h + 12 : h, 0];
  }
  return null;
}

const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());
