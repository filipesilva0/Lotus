// 0.34 Automations: "when this happens, do that", run by the core while Lotus is open (also when it
// is hidden in the tray). The shapes and pure rules are in src/tasks/automations.ts.
//
// Triggers: a new file in a folder · a task finished · the PC woke up or Lotus started · a new git
// commit · a schedule · a phone message (phone.ts) · another app (the Local API, localApi.ts).
// Each run goes through the board's job queue (scheduler.ts), so automations, tasks and routines
// never fill the graphics card's memory together.
//
// kv: lotus.automations.v1 (the list, the core writes it) · lotus.automations.runs.v1 (history) ·
// lotus.automations.state.v1 (what each watcher has seen; never sent to windows).
// RPC: automations_get · automation_save · automation_remove · automation_run · automation_stop ·
// automation_bg_input · automation_bg_done (the window cuts out pictures for "Remove the background").
// Events: { type: 'automations', list?, runs? } · { type: 'automation-bg', reqId } · { type: 'automation-notify', title, body }.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, copyFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import type { Db } from './db';
import { kvApply, kvGet } from './kv';
import type { AgentService } from './agent/service';
import { readAgentSettings } from './agent/service';
import type { BoardService } from './scheduler';
import type { Builtins } from './engines/manager';
import type { Task } from '../../src/tasks/kanban';
import { nextRun, validateCron } from '../../src/tasks/cron';
import {
  askPrompt, checkAutomation, fileMatches, fillIn, isAudioOrVideo, isPicture, matchPhoneWord, phoneWord, safeFileName, stepLabel, stamp,
  type AutoStep, type AutoStepResult, type Automation, type AutomationRun, type Flow, type Trigger,
} from '../../src/tasks/automations';
import { officeFile } from './tools/office';
import { captionsFor } from './video/editRun';

export const AUTOMATIONS_KEY = 'lotus.automations.v1';
export const AUTO_RUNS_KEY = 'lotus.automations.runs.v1';
export const AUTO_STATE_KEY = 'lotus.automations.state.v1';
/** How often folders, commits and schedules are looked at. */
export const WATCH_MS = { value: 15_000 };
const GIT_EVERY = 4; // ticks: about once a minute
const RUNS_PER = 20;
const MAX_WAITING = 10;
const WAKE_GAP = 3 * 60_000;
const WAKE_QUIET = 10 * 60_000;
const BG_TIMEOUT = 4 * 60_000;
const MAX_TEXT = 200_000;

const uid = (p: string) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError';
const msg = (e: unknown) => (e as Error)?.message || String(e);

interface WatchState { seen?: string[]; pending?: Record<string, string>; head?: string; nextRun?: number; lastWake?: number }

/** What a git project's newest commits are. Tests replace it. */
export type GitRun = (dir: string, args: string[]) => Promise<{ ok: boolean; out: string }>;
const realGit: GitRun = async (dir, args) => {
  const exe = Bun.which('git');
  if (!exe) return { ok: false, out: 'Git is not installed on this PC.' };
  try {
    const p = Bun.spawn([exe, '-C', dir, ...args], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const code = await p.exited;
    return { ok: code === 0, out: code === 0 ? out : err || out };
  } catch (e) { return { ok: false, out: msg(e) }; }
};

export interface AutomationDeps {
  db: Db;
  studio: string;
  board: BoardService;
  agent: AgentService;
  builtins?: Builtins;
  broadcast: (e: Record<string, unknown>) => void;
  log?: (m: string) => void;
  /** Sends text (and maybe a file) to the paired phone apps; returns a problem, or null when sent. */
  phoneSend?: (text: string, file?: string) => Promise<string | null>;
  git?: GitRun;
  /** Tests: writes down what a recording says (otherwise Whisper through FFmpeg). */
  transcribe?: (file: string, signal: AbortSignal, progress: (d: string) => void) => Promise<string>;
  /** Tests: cuts out a picture (otherwise the Lotus window does it). */
  removeBg?: (file: string, signal: AbortSignal) => Promise<Uint8Array>;
}

export class AutomationService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticks = 0;
  private lastTick = 0;
  private waiting = new Map<string, number>();
  private running = new Map<string, AbortController>();
  private bgJobs = new Map<string, { file: string; done: (r: Uint8Array | Error) => void }>();
  private recentTasks = new Map<string, number>();
  private gitBusy = new Set<string>();

  constructor(private o: AutomationDeps) {
    // A run that was going when Lotus closed did not finish.
    const runs = this.runs();
    if (runs.some((r) => r.running)) this.saveRuns(runs.map((r) => (r.running ? { ...r, running: false, ok: false, output: r.output || 'Lotus closed before this run finished.' } : r)), false);
    o.board.onTaskEvent = (t, how) => this.onTask(t, how);
  }

  // ── storage ───────────────────────────────────────────────────────────────

  list(): Automation[] {
    try { const v = JSON.parse(kvGet(this.o.db, AUTOMATIONS_KEY) || '[]'); return Array.isArray(v) ? v.filter((a) => a && typeof a.id === 'string' && a.trigger && Array.isArray(a.steps)) : []; } catch { return []; }
  }
  runs(): AutomationRun[] {
    try { const v = JSON.parse(kvGet(this.o.db, AUTO_RUNS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
  }
  private state(): Record<string, WatchState> {
    try { const v = JSON.parse(kvGet(this.o.db, AUTO_STATE_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
  }
  private saveState(s: Record<string, WatchState>) { kvApply(this.o.db, { set: { [AUTO_STATE_KEY]: JSON.stringify(s) }, remove: [] }); }
  private patchState(id: string, p: Partial<WatchState>) { const s = this.state(); s[id] = { ...s[id], ...p }; this.saveState(s); }

  private saveList(list: Automation[]) {
    kvApply(this.o.db, { set: { [AUTOMATIONS_KEY]: JSON.stringify(list) }, remove: [] });
    this.o.broadcast({ type: 'automations', list });
  }
  private saveRuns(runs: AutomationRun[], send = true) {
    // The newest runs first; at most RUNS_PER for each automation.
    const count = new Map<string, number>();
    const kept = [...runs].sort((a, b) => b.at - a.at).filter((r) => { const n = (count.get(r.automationId) ?? 0) + 1; count.set(r.automationId, n); return n <= RUNS_PER; });
    kvApply(this.o.db, { set: { [AUTO_RUNS_KEY]: JSON.stringify(kept) }, remove: [] });
    if (send) this.o.broadcast({ type: 'automations', runs: kept });
  }
  private patchRun(id: string, fn: (r: AutomationRun) => AutomationRun) { this.saveRuns(this.runs().map((r) => (r.id === id ? fn(r) : r))); }
  private problem(id: string, problem: string | undefined) {
    const list = this.list();
    const a = list.find((x) => x.id === id);
    if (!a || a.problem === problem) return;
    this.saveList(list.map((x) => (x.id === id ? { ...x, problem } : x)));
  }

  snapshot() { return { list: this.list(), runs: this.runs(), waiting: Object.fromEntries(this.waiting) }; }

  /** Adds or changes one. Returns the saved automation, or why it can't be saved. */
  save(p: Partial<Automation>): Automation | { error: string } {
    const list = this.list();
    const old = p.id ? list.find((x) => x.id === p.id) : undefined;
    const steps: AutoStep[] = (Array.isArray(p.steps) ? p.steps : old?.steps ?? []).map((s) => ({ ...s, id: typeof s.id === 'string' && s.id ? s.id : uid('st') }));
    const trigger: Trigger = { ...(old?.trigger ?? { kind: 'app' }), ...(p.trigger ?? {}) } as Trigger;
    if (trigger.folder) trigger.folder = resolve(trigger.folder);
    if (trigger.kind === 'phone') trigger.word = phoneWord(trigger.word);
    const a: Automation = {
      id: old?.id ?? (typeof p.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(p.id) ? p.id : uid('auto')),
      name: String(p.name ?? old?.name ?? '').trim().slice(0, 80),
      enabled: p.enabled ?? old?.enabled ?? true,
      trigger, steps, created: old?.created ?? Date.now(), lastRun: old?.lastRun, problem: undefined,
    };
    const err = checkAutomation(a);
    if (err && a.enabled) return { error: err };
    if (trigger.kind === 'phone' && a.enabled && list.some((x) => x.id !== a.id && x.enabled && x.trigger.kind === 'phone' && phoneWord(x.trigger.word) === trigger.word)) return { error: `Another automation already starts with “${trigger.word}”.` };
    // A changed trigger starts watching afresh (files already in the new folder are left alone).
    if (!old || JSON.stringify(old.trigger) !== JSON.stringify(trigger)) { const s = this.state(); delete s[a.id]; this.saveState(s); }
    this.saveList(old ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a]);
    if (a.enabled) void this.watchOne(a, true);
    return a;
  }

  remove(id: string) {
    this.stop(id);
    this.saveList(this.list().filter((x) => x.id !== id));
    this.saveRuns(this.runs().filter((r) => r.automationId !== id));
    const s = this.state(); delete s[id]; this.saveState(s);
  }

  stop(id: string) {
    this.o.board.cancelJobs(`automation:${id}:`);
    this.running.get(id)?.abort();
    this.waiting.delete(id);
  }

  // ── starting runs ─────────────────────────────────────────────────────────

  /** Queues a run. Returns why it can't (switched off, too many waiting), or null. */
  fire(id: string, flow: Pick<Flow, 'text' | 'event'> & { file?: string }, o: { force?: boolean; priority?: 0 | 1 } = {}): string | null {
    const a = this.list().find((x) => x.id === id);
    if (!a) return 'Automation not found.';
    if (!a.enabled && !o.force) return `“${a.name}” is switched off.`;
    const n = this.waiting.get(id) ?? 0;
    if (n >= MAX_WAITING) { this.o.log?.(`automation ${a.name}: ${n} runs already waiting, skipped ${flow.event}`); return `“${a.name}” already has ${n} runs waiting.`; }
    this.waiting.set(id, n + 1);
    this.o.board.enqueueJob(`automation:${id}:${uid('r')}`, `Automation: ${a.name}`, o.priority ?? 1, async (signal) => {
      this.waiting.set(id, Math.max(0, (this.waiting.get(id) ?? 1) - 1));
      const cur = this.list().find((x) => x.id === id);
      if (!cur) return;
      await this.execute(cur, { text: flow.text, file: flow.file, event: flow.event, files: [] }, signal);
    });
    return null;
  }

  /** Run now (the Run button, the phone's /run, the Local API). */
  runNow(id: string, text = '', event = 'Started by hand'): string | null { return this.fire(id, { text, event }, { force: true, priority: 0 }); }

  /** Finds one by name or id (phone /run, the Local API). */
  find(nameOrId: string): Automation | undefined {
    const q = nameOrId.trim().toLowerCase();
    const list = this.list();
    return list.find((a) => a.id === nameOrId) ?? list.find((a) => a.name.toLowerCase() === q) ?? (q.length >= 3 ? list.find((a) => a.name.toLowerCase().startsWith(q)) : undefined);
  }

  /** A phone message: runs the automation whose word it starts with. Returns its name, or null. */
  fromPhone(message: string): { name: string; error: string | null } | null {
    for (const a of this.list()) {
      if (!a.enabled || a.trigger.kind !== 'phone') continue;
      const rest = matchPhoneWord(a.trigger.word, message);
      if (rest === null) continue;
      return { name: a.name, error: this.fire(a.id, { text: rest, event: `Phone: ${message.slice(0, 80)}` }, { priority: 0 }) };
    }
    return null;
  }

  /** Another app asked (Local API). */
  fromApp(nameOrId: string, text: string): { ok: true; name: string } | { error: string } {
    const a = this.find(nameOrId);
    if (!a) return { error: `There is no automation called “${nameOrId}”.` };
    if (a.trigger.kind !== 'app' && a.trigger.kind !== 'phone' && !a.enabled) return { error: `“${a.name}” is switched off.` };
    const e = this.fire(a.id, { text, event: 'Another app asked' }, { force: true, priority: 0 });
    return e ? { error: e } : { ok: true, name: a.name };
  }

  private onTask(t: Task, how: 'finished' | 'done') {
    if (t.source?.automationId) return; // a card an automation made never starts one (no loops)
    const at = Date.now();
    const seen = this.recentTasks.get(t.id);
    if (seen && at - seen < 10 * 60_000) return;
    this.recentTasks.set(t.id, at);
    if (this.recentTasks.size > 200) this.recentTasks.delete(this.recentTasks.keys().next().value!);
    const text = `# ${t.title}\n\n${t.description ? `${t.description}\n\n` : ''}${t.result ? `## Result\n\n${t.result}` : ''}`.trim();
    for (const a of this.list()) {
      if (!a.enabled || a.trigger.kind !== 'task_done') continue;
      const want = a.trigger.label?.trim().toLowerCase();
      if (want && !t.labels.some((l) => l.toLowerCase() === want)) continue;
      this.fire(a.id, { text, event: `${how === 'finished' ? 'Lotus finished' : 'Done'}: ${t.title}` });
    }
  }

  // ── watching ──────────────────────────────────────────────────────────────

  start() {
    if (this.timer) return;
    this.lastTick = Date.now();
    for (const a of this.list()) if (a.enabled) void this.watchOne(a, true);
    this.wake('Lotus started');
    this.timer = setInterval(() => void this.tick(), WATCH_MS.value);
    (this.timer as { unref?: () => void }).unref?.();
  }

  stopAll() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const c of this.running.values()) c.abort();
    for (const j of this.bgJobs.values()) j.done(new Error('Lotus is closing.'));
    this.bgJobs.clear();
  }

  /** One look at everything (the timer; tests call it). */
  async tick(at = Date.now()) {
    // A long gap since the last look means the PC was asleep.
    if (this.lastTick && at - this.lastTick > WATCH_MS.value + WAKE_GAP) this.wake('The PC woke up', at);
    this.lastTick = at;
    this.ticks++;
    await Promise.all(this.list().filter((a) => a.enabled).map((a) => this.watchOne(a, false, at)));
  }

  private wake(event: string, at = Date.now()) {
    for (const a of this.list()) {
      if (!a.enabled || a.trigger.kind !== 'wake') continue;
      const last = this.state()[a.id]?.lastWake ?? 0;
      if (at - last < WAKE_QUIET) continue;
      this.patchState(a.id, { lastWake: at });
      this.fire(a.id, { text: '', event });
    }
  }

  private async watchOne(a: Automation, first: boolean, at = Date.now()) {
    try {
      const t = a.trigger;
      if (t.kind === 'folder') this.scanFolder(a);
      else if (t.kind === 'git_commit' && (first || this.ticks % GIT_EVERY === 0)) await this.checkGit(a);
      else if (t.kind === 'schedule') this.checkSchedule(a, at);
    } catch (e) { this.o.log?.(`automation ${a.name}: ${msg(e)}`); }
  }

  /** New files: ones not seen before whose size stayed the same between two looks (done copying). */
  scanFolder(a: Automation) {
    const dir = a.trigger.folder ?? '';
    if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) { this.problem(a.id, `The folder ${dir || '(none)'} isn’t there. Pick it again.`); return; }
    let names: string[];
    try { names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && fileMatches(d.name, a.trigger.files ?? 'any')).map((d) => d.name); }
    catch (e) { this.problem(a.id, `Lotus can’t read ${dir}: ${msg(e)}`); return; }
    if (a.problem) this.problem(a.id, undefined);
    const st = this.state()[a.id] ?? {};
    if (!st.seen) { this.patchState(a.id, { seen: names.slice(-2000), pending: {} }); return; }
    const seen = new Set(st.seen);
    const pending = { ...(st.pending ?? {}) };
    const fresh: string[] = [];
    for (const n of names) {
      if (seen.has(n)) continue;
      let sig = '';
      try { const s = statSync(join(dir, n)); sig = `${s.size}:${Math.round(s.mtimeMs)}`; if (!s.size) continue; } catch { continue; }
      if (pending[n] === sig) { fresh.push(n); seen.add(n); delete pending[n]; } else pending[n] = sig;
    }
    for (const k of Object.keys(pending)) if (!names.includes(k)) delete pending[k];
    // Files that went away are forgotten, so a file put back later counts as new again.
    const now = names.filter((n) => seen.has(n));
    if (fresh.length || JSON.stringify(now) !== JSON.stringify(st.seen) || JSON.stringify(pending) !== JSON.stringify(st.pending ?? {})) this.patchState(a.id, { seen: now.slice(-2000), pending });
    for (const n of fresh) this.fire(a.id, { text: '', file: join(dir, n), event: `New file: ${n}` });
  }

  private async checkGit(a: Automation) {
    const dir = a.trigger.folder ?? '';
    if (this.gitBusy.has(a.id)) return;
    this.gitBusy.add(a.id);
    try {
      const git = this.o.git ?? realGit;
      if (!dir || !existsSync(dir)) { this.problem(a.id, `The folder ${dir || '(none)'} isn’t there. Pick it again.`); return; }
      const h = await git(dir, ['rev-parse', 'HEAD']);
      if (!h.ok) { this.problem(a.id, /not installed/.test(h.out) ? h.out : `${basename(dir)} isn’t a git project with commits yet.`); return; }
      if (a.problem) this.problem(a.id, undefined);
      const head = h.out.trim();
      const st = this.state()[a.id] ?? {};
      if (!st.head) { this.patchState(a.id, { head }); return; }
      if (st.head === head) return;
      this.patchState(a.id, { head });
      // The change since the last commit Lotus saw (or just the newest one after a rebase).
      const base = (await git(dir, ['merge-base', '--is-ancestor', st.head, head])).ok ? st.head : `${head}~1`;
      const log = await git(dir, ['log', '--no-color', '--format=%h %s', `${base}..${head}`, '-n', '20']);
      const diff = await git(dir, ['diff', '--no-color', '--stat', '--patch', '-M', base, head]);
      const subjects = log.ok ? log.out.trim().split('\n').filter(Boolean) : [];
      const text = `Project: ${basename(dir)}\nCommits:\n${subjects.join('\n') || head.slice(0, 7)}\n\n${(diff.ok ? diff.out : '').slice(0, 40_000)}${diff.out.length > 40_000 ? '\n… (the rest of the change is cut)' : ''}`;
      this.fire(a.id, { text, event: subjects.length > 1 ? `${subjects.length} commits in ${basename(dir)}` : `Commit ${subjects[0] ?? head.slice(0, 7)}` });
    } finally { this.gitBusy.delete(a.id); }
  }

  private checkSchedule(a: Automation, at: number) {
    const cron = a.trigger.schedule ?? '';
    if (validateCron(cron)) return;
    const st = this.state()[a.id] ?? {};
    if (st.nextRun === undefined || st.nextRun > at + 400 * 86_400_000) { this.patchState(a.id, { nextRun: nextRun(cron, new Date(at))?.getTime() }); return; }
    if (st.nextRun > at) return;
    this.patchState(a.id, { nextRun: nextRun(cron, new Date(at))?.getTime() });
    this.fire(a.id, { text: '', event: 'On schedule' });
  }

  // ── running the steps ─────────────────────────────────────────────────────

  private outDir(a: Automation, step: AutoStep): string {
    const f = step.folder?.trim();
    const dir = f && isAbsolute(f) ? f : join(this.o.studio, 'Automations', safeFileName(a.name, 'Automation'));
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  async execute(a: Automation, flow: Flow, signal: AbortSignal): Promise<AutomationRun> {
    const ctrl = new AbortController();
    const stopAll = () => ctrl.abort();
    signal.addEventListener('abort', stopAll);
    this.running.set(a.id, ctrl);
    const started = Date.now();
    const run: AutomationRun = { id: uid('ar'), automationId: a.id, at: started, ms: 0, ok: false, event: flow.event, steps: [], output: '', files: [], running: true };
    this.saveRuns([run, ...this.runs()]);
    this.saveList(this.list().map((x) => (x.id === a.id ? { ...x, lastRun: started } : x)));
    const origin = flow.file;
    let ok = true;
    for (const step of a.steps) {
      if (ctrl.signal.aborted) { run.steps.push({ kind: step.kind, label: stepLabel(step.kind), ok: false, detail: 'Stopped' }); ok = false; break; }
      let res: AutoStepResult;
      try {
        const detail = await this.step(a, step, flow, origin, ctrl.signal);
        res = { kind: step.kind, label: stepLabel(step.kind), ok: true, detail };
      } catch (e) {
        res = { kind: step.kind, label: stepLabel(step.kind), ok: false, detail: isAbort(e) || ctrl.signal.aborted ? 'Stopped' : msg(e) };
        ok = false;
      }
      run.steps.push(res);
      this.patchRun(run.id, (r) => ({ ...r, steps: [...run.steps], files: [...flow.files], output: flow.text.slice(0, 20_000) }));
      if (!ok) break;
    }
    signal.removeEventListener('abort', stopAll);
    if (this.running.get(a.id) === ctrl) this.running.delete(a.id);
    const fail = run.steps.find((s) => !s.ok);
    const done: AutomationRun = { ...run, running: false, ok, ms: Date.now() - started, files: flow.files, output: (ok ? flow.text : `${fail?.label}: ${fail?.detail}`).slice(0, 20_000) || (ok ? 'Done.' : '') };
    this.patchRun(run.id, () => done);
    // Files it made in the folder it watches are not new files for it.
    if (a.trigger.kind === 'folder' && a.trigger.folder) {
      const mine = flow.files.filter((f) => resolve(dirname(f)) === resolve(a.trigger.folder!)).map((f) => basename(f));
      if (mine.length) { const st = this.state()[a.id] ?? {}; this.patchState(a.id, { seen: [...new Set([...(st.seen ?? []), ...mine])].slice(-2000) }); }
    }
    return done;
  }

  private async step(a: Automation, s: AutoStep, f: Flow, origin: string | undefined, signal: AbortSignal): Promise<string> {
    const now = new Date();
    // {file} and {name} in a step's words are the file that started it (not one a step made since).
    const named = { ...f, file: origin ?? f.file };
    switch (s.kind) {
      case 'transcribe': {
        if (!f.file || !isAudioOrVideo(f.file)) throw new Error('This step needs a recording or a video. Start it with a new audio or video file.');
        const text = (await this.transcribe(f.file, signal)).trim();
        f.text = text || '(Nothing was said in this recording.)';
        return `${text.split(/\s+/).filter(Boolean).length} words from ${basename(f.file)}`;
      }
      case 'ask': {
        const model = this.o.board.chatModel();
        if (!model) throw new Error('No chat model is picked. Choose one in Chat or Settings → Models.');
        const tools = !!s.tools && readAgentSettings(this.o.db).enabled;
        const folders = [a.trigger.folder, f.file ? dirname(f.file) : undefined].filter((x): x is string => !!x && existsSync(x));
        const system = `You are Lotus, running an automation called “${a.name}” on the user's own PC, with nobody watching. Today is ${now.toString()}.
What started it: ${f.event}.${f.file ? `\nThe file: ${f.file}` : ''}
${tools ? 'Use your tools when the instructions need them. ' : 'You cannot use tools here: work only from the text you are given. '}Do what the instructions ask and reply with the result only (no greeting, no "here is"), in GitHub Flavored Markdown. If you are asked for slides, put a line with --- between slides and start each with # and its title. If you are asked for a table for Excel, reply with CSV only.`;
        const r = await this.o.board.runAgent({ model, source: 'automation', ref: a.id, memoryOn: true, web: !!s.web, folders, ...(tools ? {} : { only: [] }), prompt: (s.prompt || a.name).slice(0, 400),
          messages: [{ role: 'system', content: system }, { role: 'user', content: askPrompt(s.prompt ?? '', { text: f.text, file: named.file }, now) }], options: { temperature: 0.3, numPredict: 2500 } }, signal);
        const text = r.content.trim();
        if (!text) throw new Error('The model gave no answer. Try again, or try a larger model.');
        f.text = text.slice(0, MAX_TEXT);
        return `${text.split(/\s+/).length} words`;
      }
      case 'remove_bg': {
        if (!f.file || !isPicture(f.file)) throw new Error('This step needs a picture (PNG, JPG, WebP or BMP).');
        const png = await this.cutOut(f.file, signal);
        const dir = this.outDir(a, s);
        const out = freeName(dir, `${basename(f.file).replace(/\.[^.]+$/, '')} no background`, '.png');
        writeFileSync(out, png);
        f.file = out; f.files.push(out);
        return `Saved ${basename(out)}`;
      }
      case 'make_file': {
        const fmt = s.format ?? 'md';
        const dir = this.outDir(a, s);
        const base = safeFileName(fillIn(s.name?.trim() || (named.file ? '{name}' : `${a.name} {date}`), named, now), `${a.name} ${stamp(now)}`);
        const out = freeName(dir, base, `.${fmt}`);
        const body = f.text.trim() || f.event;
        const bytes = fmt === 'md' || fmt === 'txt' ? new TextEncoder().encode(fmt === 'txt' ? body : `${body}\n`) : await officeFile(out, body, base);
        if (!bytes) throw new Error(`Lotus can’t make .${fmt} files.`);
        writeFileSync(out, bytes);
        f.file = out; f.files.push(out);
        return `Saved ${basename(out)}`;
      }
      case 'move': {
        const from = origin && existsSync(origin) ? origin : f.file && existsSync(f.file) ? f.file : '';
        if (!from) throw new Error('There is no file to move.');
        const to = s.folder?.trim();
        if (!to || !isAbsolute(to)) throw new Error('Pick the folder to move it to.');
        mkdirSync(to, { recursive: true });
        const ext = extname(from);
        const dest = freeName(to, basename(from, ext), ext);
        try { renameSync(from, dest); } catch { copyFileSync(from, dest); rmSync(from, { force: true }); }
        if (f.file === from) f.file = dest;
        return `Moved ${basename(from)} to ${basename(to)}`;
      }
      case 'card': {
        const title = (fillIn(s.prompt?.trim() || `${a.name} · {date}`, { ...named, text: f.text.split('\n')[0].slice(0, 80) }, now)).slice(0, 140);
        const files = f.files.length ? `\n\nFiles: ${f.files.map((x) => basename(x)).join(', ')}` : '';
        const t = this.o.board.addTask({ title, description: `${f.text.trim() || f.event}${files}`.slice(0, 20_000), status: 'review', assignee: 'me', source: { routineId: '', name: a.name, automationId: a.id } });
        return `Card “${t.title}” is in Review`;
      }
      case 'notify': {
        const body = (s.prompt?.trim() ? fillIn(s.prompt, named, now) : f.text.trim() || f.event).replace(/\s+/g, ' ').slice(0, 240);
        this.o.broadcast({ type: 'automation-notify', title: a.name, body, file: f.file });
        return 'Shown';
      }
      case 'phone': {
        if (!this.o.phoneSend) throw new Error('Set up your phone first: Automate → Phone.');
        const text = s.prompt?.trim() ? fillIn(s.prompt, named, now) : `${a.name}\n\n${f.text.trim() || f.event}`;
        const err = await this.o.phoneSend(text, f.files.length ? f.file : undefined);
        if (err) throw new Error(err);
        return 'Sent';
      }
    }
  }

  /** Writes down what a recording says (also phone voice notes). */
  async transcribe(file: string, signal: AbortSignal): Promise<string> {
    if (this.o.transcribe) return this.o.transcribe(file, signal, () => undefined);
    const b = this.o.builtins;
    const ffmpeg = b?.videoTool('ffmpeg');
    if (!b || !ffmpeg) throw new Error('Writing down recordings needs FFmpeg. Install it in Settings → Models → Lotus Engines → FFmpeg.');
    const model = b.engineInfo('sherpa').installed ? b.installed().find((m) => m.kind === 'dictation')?.id : undefined;
    if (!model) throw new Error('Writing down recordings needs a dictation model. Download one in Settings → Models → Dictation.');
    const dir = join(this.o.studio, 'Automations', '.work', uid('t'));
    mkdirSync(dir, { recursive: true });
    try {
      const cues = await captionsFor({ t: { ffmpeg, ffprobe: b.videoTool('ffprobe') }, dir, signal, progress: () => undefined, transcribe: (wav, o) => b.transcribe(model, wav, { language: o.language, signal: o.signal, warm: true }) }, file);
      return cues.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  /** The background remover runs in the Lotus window (its ONNX model is there); the core asks it. */
  private cutOut(file: string, signal: AbortSignal): Promise<Uint8Array> {
    if (this.o.removeBg) return this.o.removeBg(file, signal);
    return new Promise((ok, no) => {
      const reqId = uid('bg');
      const end = (r: Uint8Array | Error) => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); this.bgJobs.delete(reqId); if (r instanceof Error) no(r); else ok(r); };
      const onAbort = () => end(new DOMException('Stopped', 'AbortError') as unknown as Error);
      const timer = setTimeout(() => end(new Error('The Lotus window didn’t answer. Removing backgrounds needs Lotus open (it can be hidden in the tray).')), BG_TIMEOUT);
      signal.addEventListener('abort', onAbort);
      this.bgJobs.set(reqId, { file, done: end });
      this.o.broadcast({ type: 'automation-bg', reqId, name: basename(file) });
    });
  }

  bgInput(reqId: string): { name: string; b64: string } | { error: string } {
    const j = this.bgJobs.get(reqId);
    if (!j) return { error: 'That picture is no longer waiting.' };
    try { return { name: basename(j.file), b64: Buffer.from(readFileSync(j.file)).toString('base64') }; } catch (e) { return { error: msg(e) }; }
  }

  bgDone(reqId: string, b64: string, error: string): boolean {
    const j = this.bgJobs.get(reqId);
    if (!j) return false;
    j.done(error ? new Error(error) : Buffer.from(b64, 'base64'));
    return true;
  }
}

/** A file name in `dir` that isn't taken yet: "name.ext", then "name (2).ext"… */
export function freeName(dir: string, base: string, ext: string): string {
  let p = join(dir, `${base}${ext}`);
  for (let i = 2; existsSync(p) && i < 1000; i++) p = join(dir, `${base} (${i})${ext}`);
  return p;
}

/** Automation RPC methods (server.ts). */
export function automationRpc(s: AutomationService, method: string, a: Record<string, unknown>): { found: boolean; value?: unknown } {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const err = (e: string | null) => (e ? { error: e } : { ok: true });
  switch (method) {
    case 'automations_get': return { found: true, value: s.snapshot() };
    case 'automation_save': return { found: true, value: s.save((a.automation ?? a) as Partial<Automation>) };
    case 'automation_remove': s.remove(str(a.id)); return { found: true, value: { ok: true } };
    case 'automation_run': return { found: true, value: err(s.runNow(str(a.id), str(a.text))) };
    case 'automation_stop': s.stop(str(a.id)); return { found: true, value: { ok: true } };
    case 'automation_bg_input': return { found: true, value: s.bgInput(str(a.reqId)) };
    case 'automation_bg_done': return { found: true, value: s.bgDone(str(a.reqId), str(a.b64), str(a.error)) };
    default: return { found: false };
  }
}
