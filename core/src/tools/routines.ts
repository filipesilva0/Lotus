// routine.add / routine.list / routine.remove (0.10.1): scheduled routines ("cron jobs") on the Tasks
// page (lotus.db `routines` since phase 2). Each run, Lotus does the routine's instructions and keeps the answer,
// posts it to the board, or turns it into a task. The window's scheduler runs them; saves reach it
// like any other saved change (the core's scheduler runs them since phase 2).

import type { Tool, ToolCtx } from '../agent/types';
import { cronFromPreset, describeCron, nextRun, onceSchedule, validateCron } from '../../../src/tasks/cron';
import { parseWhen } from '../../../src/tasks/when';

export const ROUTINES_KEY = 'lotus.routines.v1';
const saveRoutines = (ctx: ToolCtx, list: SavedRoutine[]) => (ctx.board ? ctx.board.setRoutines(list as never) : ctx.kvSet(ROUTINES_KEY, JSON.stringify(list)));
const uid = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

interface SavedRoutine { id: string; name: string; prompt: string; schedule: string; enabled: boolean; action: 'log' | 'card' | 'task'; web: boolean; catchUp: boolean; nextRun?: number; runs: unknown[]; created: number }

export function readRoutines(ctx: Pick<ToolCtx, 'kvGet' | 'board'>): SavedRoutine[] {
  if (ctx.board) return ctx.board.routines() as SavedRoutine[];
  try { const v = JSON.parse(ctx.kvGet(ROUTINES_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

const WEEKDAYS: Record<string, number> = { sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, wednesday: 3, wed: 3, thursday: 4, thu: 4, friday: 5, fri: 5, saturday: 6, sat: 6 };

/**
 * A schedule from what a model is likely to send: a cron expression, or "daily 08:30",
 * "weekdays 9:00", "weekly monday 18:00", "monthly 10:00", "hourly", "every 2 hours".
 */
export function scheduleFrom(raw: string): { cron: string } | { error: string } {
  const s = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return { error: 'A routine needs a schedule.' };
  if (!validateCron(s)) return { cron: s };
  const time = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/.exec(s);
  let hh = time ? Number(time[1]) : 9;
  const mm = time?.[2] ? Number(time[2]) : 0;
  if (time?.[3] === 'pm' && hh < 12) hh += 12;
  if (time?.[3] === 'am' && hh === 12) hh = 0;
  if (hh > 23 || mm > 59) return { error: `“${raw}” has a time Lotus can't read. Use a cron expression like "30 8 * * *" or "daily 08:30".` };
  const at = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  const every = /every (\d+) hours?/.exec(s);
  if (every) return { cron: cronFromPreset('hourly', `00:${String(mm).padStart(2, '0')}`, 1, Math.max(1, Math.min(23, Number(every[1])))) };
  if (/\bhourly|every hour\b/.test(s)) return { cron: cronFromPreset('hourly', `00:${String(mm).padStart(2, '0')}`) };
  if (/weekdays?|work ?days|monday to friday/.test(s)) return { cron: cronFromPreset('weekdays', at) };
  const day = Object.keys(WEEKDAYS).find((d) => new RegExp(`\\b${d}s?\\b`).test(s));
  if (day) return { cron: cronFromPreset('weekly', at, WEEKDAYS[day]) };
  if (/monthly|every month/.test(s)) return { cron: cronFromPreset('monthly', at) };
  if (/daily|every day|each day|every morning|every evening|every night|\bat\b/.test(s) || time) return { cron: cronFromPreset('daily', at) };
  return { error: `“${raw}” is not a schedule Lotus can read. Use a cron expression ("0 9 * * 1-5") or words like "daily 08:30", "weekdays 9:00", "weekly friday 17:00", "every 2 hours".` };
}

export const routineAdd: Tool = {
  name: 'routine.add', label: 'Scheduling a routine', risk: 'write',
  description: 'Schedule a routine (a cron job): something Lotus does by itself on a schedule, e.g. a morning news summary, a weekly review, a daily reminder. Shown in Automate → Automations → On a schedule.',
  parameters: { type: 'object', properties: {
    name: { type: 'string', description: 'Short name in the language the user wrote in, e.g. "Morning briefing" or "Resumo da manhã".' },
    instructions: { type: 'string', description: 'What Lotus should do each time it runs, written as a request to Lotus.' },
    schedule: { type: 'string', description: 'A 5-field cron expression in local time ("30 8 * * 1-5") or words: "daily 08:30", "weekdays 9:00", "weekly monday 18:00", "monthly 10:00", "every 2 hours".' },
    result: { type: 'string', description: '"keep" (default: keep the answer in the routine\'s history), "card" (post it to the board for review) or "task" (add a task Lotus then works through).', enum: ['keep', 'card', 'task'] },
    web: { type: 'boolean', description: 'Search the web first (for news, prices, weather…).' },
  }, required: ['name', 'instructions', 'schedule'] },
  describe: (a) => `Schedule “${String(a.name)}” (${String(a.schedule)})`,
  async run(a, ctx) {
    const name = String(a.name ?? '').trim().slice(0, 80);
    const prompt = String(a.instructions ?? a.prompt ?? '').trim().slice(0, 4000);
    if (!name || !prompt) return { ok: false, text: 'A routine needs a name and instructions.', summary: 'Missing name or instructions' };
    const sch = scheduleFrom(String(a.schedule ?? ''));
    if ('error' in sch) return { ok: false, text: sch.error, summary: 'Schedule not understood' };
    const all = readRoutines(ctx);
    const action = a.result === 'card' ? 'card' : a.result === 'task' ? 'task' : 'log';
    const r: SavedRoutine = { id: uid('rt'), name, prompt, schedule: sch.cron, enabled: true, action, web: a.web === true, catchUp: false, runs: [], created: Date.now(), nextRun: nextRun(sch.cron, new Date())?.getTime() };
    saveRoutines(ctx, [...all, r]);
    const when = describeCron(sch.cron);
    const next = r.nextRun ? new Date(r.nextRun).toLocaleString() : 'never';
    return { ok: true, text: `Scheduled routine ${r.id} “${name}”: ${when} (cron ${sch.cron}); next run ${next}.`, summary: `Scheduled “${name}”: ${when}`, data: { routineId: r.id } };
  },
};

export const routineList: Tool = {
  name: 'routine.list', label: 'Reading the routines', risk: 'read',
  description: 'List the scheduled routines (cron jobs) with their schedules and next runs.',
  parameters: { type: 'object', properties: {} },
  async run(_a, ctx) {
    const all = readRoutines(ctx);
    return {
      ok: true,
      text: all.length ? all.map((r) => `${r.id} · ${r.name} · ${describeCron(r.schedule)} (${r.schedule}) · ${r.enabled ? `next ${r.nextRun ? new Date(r.nextRun).toLocaleString() : 'not scheduled'}` : 'paused'}`).join('\n') : 'No routines.',
      summary: `${all.length} routine${all.length === 1 ? '' : 's'}`,
    };
  },
};

export const routineRemove: Tool = {
  name: 'routine.remove', label: 'Removing a routine', risk: 'risky',
  description: 'Delete a scheduled routine by id or name.',
  parameters: { type: 'object', properties: { routine: { type: 'string', description: 'The routine id, or its name.' } }, required: ['routine'] },
  describe: (a) => `Delete the routine “${String(a.routine)}”`,
  async run(a, ctx) {
    const ref = String(a.routine ?? '').trim().toLowerCase();
    const all = readRoutines(ctx);
    const hit = all.filter((r) => r.id === String(a.routine).trim() || r.name.toLowerCase() === ref);
    const found = hit.length ? hit : all.filter((r) => r.name.toLowerCase().includes(ref));
    if (found.length !== 1) return { ok: false, text: found.length ? `“${a.routine}” matches ${found.length} routines: ${found.map((r) => `${r.name} (${r.id})`).join(', ')}. Use the id.` : `No routine matches “${a.routine}”.`, summary: 'Routine not found' };
    saveRoutines(ctx, all.filter((r) => r.id !== found[0].id));
    return { ok: true, text: `Deleted the routine “${found[0].name}”.`, summary: `Deleted “${found[0].name}”` };
  },
};

/** 0.33: one-off jobs from chat ("do this at 6 pm", "remind me tomorrow at 9"). */
export const routineOnce: Tool = {
  name: 'routine.once', label: 'Scheduling a job', risk: 'write',
  description: 'Do something once, later, by yourself: "at 6 pm summarise my notes", "remind me tomorrow at 9 to call Ana", "in 2 hours check the price". Lotus runs it at that time (or as soon as it is open again). For repeating jobs use routine.add.',
  parameters: { type: 'object', properties: {
    name: { type: 'string', description: 'Short name in the language the user wrote in, e.g. "Call Ana" or "Ligar à Ana".' },
    instructions: { type: 'string', description: 'What Lotus should do then, written as a request to Lotus. For a reminder: "Remind the user to …".' },
    when: { type: 'string', description: 'When, in local time, as the user said it: "6 pm", "tomorrow at 9", "friday 10am", "in 30 minutes", "2026-12-01 14:30".' },
    result: { type: 'string', description: '"card" (default: put the result on the board for the user to see), "keep" (only in the routine\'s history) or "task" (add a task Lotus works through).', enum: ['card', 'keep', 'task'] },
    web: { type: 'boolean', description: 'Search the web first (news, prices, weather…).' },
  }, required: ['instructions', 'when'] },
  describe: (a) => `Do “${String(a.name || a.instructions).slice(0, 60)}” ${String(a.when)}`,
  async run(a, ctx) {
    const prompt = String(a.instructions ?? a.prompt ?? '').trim().slice(0, 4000);
    const name = (String(a.name ?? '').trim() || prompt.replace(/^remind (the user|me) to /i, '').split(/[.\n]/)[0]).slice(0, 80);
    if (!prompt) return { ok: false, text: 'A job needs instructions.', summary: 'Missing instructions' };
    const w = parseWhen(String(a.when ?? ''));
    if ('error' in w) return { ok: false, text: w.error, summary: 'Time not understood' };
    const schedule = onceSchedule(w.at);
    const action = a.result === 'keep' ? 'log' : a.result === 'task' ? 'task' : 'card';
    // catchUp: if Lotus is closed at that time, the job runs when it opens again.
    const r: SavedRoutine = { id: uid('rt'), name, prompt, schedule, enabled: true, action, web: a.web === true, catchUp: true, runs: [], created: Date.now(), nextRun: w.at.getTime() };
    saveRoutines(ctx, [...readRoutines(ctx), r]);
    const when = describeCron(schedule).replace(/^Once · /, '');
    return { ok: true, text: `Scheduled “${name}” once, ${w.at.toString()} (routine ${r.id}). If Lotus is closed then, it runs when Lotus opens. It shows in Automate → Automations → On a schedule.`, summary: `Scheduled “${name}” · ${when}`, data: { routineId: r.id, at: w.at.getTime() } };
  },
};

export const ROUTINE_TOOLS = [routineAdd, routineOnce, routineList, routineRemove];
