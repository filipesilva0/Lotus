// 0.34 Automations: "when this happens, do that" (folders, finished tasks, wake, commits, schedules),
// steps that chain, the phone bots (Telegram, Discord) and the Local API's automation endpoints.

import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db';
import { kvApply } from '../src/kv';
import { AgentService } from '../src/agent/service';
import { BoardService } from '../src/scheduler';
import { AutomationService, freeName, type GitRun } from '../src/automations';
import { PhoneService, isPairing, readPhone, PHONE_KEY } from '../src/phone';
import { LocalApi, LOCAL_API_KEY } from '../src/localApi';
import { askPrompt, checkAutomation, describeTrigger, fileMatches, fillIn, fromIdea, IDEAS, matchPhoneWord, phoneText, phoneWord, safeFileName, splitMessage, type AutomationRun } from '../../src/tasks/automations';
import { fakeOllama, last } from './fakes';

const dirs: string[] = [];
const stops: (() => void)[] = [];
const dbs: Db[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v34-${p}-`)); dirs.push(d); return d; };
afterAll(() => {
  stops.forEach((s) => { try { s(); } catch { /* stopped */ } });
  dbs.forEach((d) => { try { d.sql.close(); } catch { /* closed */ } });
  dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } });
});

function setup(o: { reply?: (prompt: string) => string; git?: GitRun; transcribe?: (f: string) => Promise<string>; removeBg?: (f: string) => Promise<Uint8Array>; phoneSend?: (t: string, f?: string) => Promise<string | null> } = {}) {
  const ol = fakeOllama((ms) => ({ content: (o.reply ?? ((p) => `Summary of: ${p.slice(0, 60)}`))(last(ms, 'user')!.content) }));
  stops.push(ol.stop);
  const db = openDb(tmp('db'));
  dbs.push(db);
  kvApply(db, { set: { 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', imageEngine: 'comfyui', selectedModel: 'fake', agentTools: false }), 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }) }, remove: [] });
  const studio = tmp('studio');
  const events: Record<string, unknown>[] = [];
  const broadcast = (e: Record<string, unknown>) => { events.push(e); };
  const agent = new AgentService({ db, studio, broadcast });
  const board = new BoardService({ db, agent, broadcast });
  agent.board = board;
  stops.push(() => board.stop());
  const auto = new AutomationService({ db, studio, board, agent, broadcast, git: o.git, transcribe: o.transcribe ? (f) => o.transcribe!(f) : undefined, removeBg: o.removeBg ? (f) => o.removeBg!(f) : undefined, phoneSend: o.phoneSend });
  stops.push(() => auto.stopAll());
  return { db, studio, board, agent, auto, events, ol };
}

async function settle(auto: AutomationService, id: string, n = 1): Promise<AutomationRun[]> {
  for (let i = 0; i < 400; i++) {
    const runs = auto.runs().filter((r) => r.automationId === id && !r.running);
    if (runs.length >= n) return runs;
    await Bun.sleep(15);
  }
  throw new Error(`no run finished: ${JSON.stringify(auto.runs())}`);
}

describe('the shared rules (src/tasks/automations.ts)', () => {
  test('which new files count', () => {
    expect(fileMatches('talk.m4a', 'audio')).toBe(true);
    expect(fileMatches('talk.M4A', 'audio')).toBe(true);
    expect(fileMatches('photo.jpg', 'audio')).toBe(false);
    expect(fileMatches('photo.jpg', 'picture')).toBe(true);
    expect(fileMatches('movie.mp4.crdownload')).toBe(false);
    expect(fileMatches('.DS_Store')).toBe(false);
    expect(fileMatches('~$report.docx', 'document')).toBe(false);
    expect(fileMatches('report.docx', 'document')).toBe(true);
    expect(fileMatches('anything.xyz')).toBe(true);
  });

  test('phone words', () => {
    expect(phoneWord('/Note:')).toBe('note');
    expect(matchPhoneWord('note', 'note buy milk')).toBe('buy milk');
    expect(matchPhoneWord('note', '/note: buy milk')).toBe('buy milk');
    expect(matchPhoneWord('note', 'Note')).toBe('');
    expect(matchPhoneWord('note', 'notes are great')).toBeNull();
    expect(matchPhoneWord('', 'note x')).toBeNull();
  });

  test('filling in a step’s words', () => {
    const d = new Date(2026, 10, 29, 9, 5);
    expect(fillIn('{name} summary {date}', { text: 'x', file: 'C:\\Rec\\Team call.m4a' }, d)).toBe('Team call summary 2026-11-29 09.05');
    expect(fillIn('Review · {event}', { text: '', event: 'Commit abc fix' }, d)).toBe('Review · Commit abc fix');
    expect(askPrompt('Sum it up.', { text: 'hello world' }, d)).toBe('Sum it up.\n\n---\nhello world');
    expect(askPrompt('Translate: {text}', { text: 'hola' }, d)).toBe('Translate: hola');
    expect(askPrompt('Read it.', { text: '', file: '/a/b.pdf' }, d)).toContain('/a/b.pdf');
    expect(safeFileName('a/b:c?')).toBe('a b c');
    expect(safeFileName('CON')).toBe('result');
  });

  test('what an automation needs before it can run', () => {
    expect(checkAutomation({ name: '', trigger: { kind: 'wake' }, steps: [{ id: '1', kind: 'notify' }] })).toContain('name');
    expect(checkAutomation({ name: 'x', trigger: { kind: 'folder' }, steps: [{ id: '1', kind: 'notify' }] })).toContain('folder');
    expect(checkAutomation({ name: 'x', trigger: { kind: 'schedule', schedule: 'nope' }, steps: [{ id: '1', kind: 'notify' }] })).toBeTruthy();
    expect(checkAutomation({ name: 'x', trigger: { kind: 'phone', word: '' }, steps: [{ id: '1', kind: 'notify' }] })).toContain('word');
    expect(checkAutomation({ name: 'x', trigger: { kind: 'wake' }, steps: [] })).toContain('step');
    expect(checkAutomation({ name: 'x', trigger: { kind: 'wake' }, steps: [{ id: '1', kind: 'notify' }] })).toBeNull();
    expect(describeTrigger({ kind: 'folder', folder: '/home/me/Voice notes/', files: 'audio' })).toBe('New recording in Voice notes');
    expect(describeTrigger({ kind: 'phone', word: '/note' })).toBe('“note” from my phone');
    // Every idea is valid once its folder is filled in.
    for (const idea of IDEAS) {
      const a = fromIdea(idea);
      if (a.trigger.kind === 'folder' || a.trigger.kind === 'git_commit') a.trigger.folder = '/x';
      expect(checkAutomation(a)).toBeNull();
    }
  });

  test('phone text: split to fit, Markdown made plain', () => {
    const parts = splitMessage(`${'word '.repeat(900)}`, 2000);
    expect(parts.length).toBe(3);
    expect(parts.every((p) => p.length <= 2000)).toBe(true);
    expect(phoneText('## Plan\n- **Buy** milk\n[Docs](https://x.y)')).toBe('Plan\n• Buy milk\nDocs (https://x.y)');
  });

  test('free file names', () => {
    const d = tmp('names');
    writeFileSync(join(d, 'a.txt'), '1');
    writeFileSync(join(d, 'a (2).txt'), '1');
    expect(freeName(d, 'a', '.txt')).toBe(join(d, 'a (3).txt'));
    expect(freeName(d, 'b', '.txt')).toBe(join(d, 'b.txt'));
  });
});

describe('watching a folder', () => {
  test('only files that arrive later, once they stop growing; steps chain into a transcript, a summary in Word and a card', async () => {
    const { auto, board, studio, ol } = setup({ transcribe: async () => 'We agreed to ship on Friday. Ana writes the notes.' });
    const watch = tmp('watch');
    writeFileSync(join(watch, 'old.m4a'), 'old');
    const a = auto.save({ name: 'Transcribe calls', trigger: { kind: 'folder', folder: watch, files: 'audio' }, steps: [
      { id: '', kind: 'transcribe' }, { id: '', kind: 'make_file', format: 'txt', name: '{name} transcript' },
      { id: '', kind: 'ask', prompt: 'Sum up this call.' }, { id: '', kind: 'make_file', format: 'docx', name: '{name} summary' }, { id: '', kind: 'card' },
    ] });
    if ('error' in a) throw new Error(a.error);
    await auto.tick();
    writeFileSync(join(watch, 'call.m4a'), 'new');
    writeFileSync(join(watch, 'photo.jpg'), 'not audio');
    await auto.tick(); // seen once: maybe still copying
    expect(auto.runs()).toHaveLength(0);
    await auto.tick(); // same size twice: done
    const [run] = await settle(auto, a.id);
    expect(run.ok).toBe(true);
    expect(run.event).toBe('New file: call.m4a');
    expect(run.steps.map((s) => s.ok)).toEqual([true, true, true, true, true]);
    const out = join(studio, 'Automations', 'Transcribe calls');
    expect(readFileSync(join(out, 'call transcript.txt'), 'utf8')).toContain('ship on Friday');
    expect(readFileSync(join(out, 'call summary.docx')).subarray(0, 2).toString()).toBe('PK');
    // The AI got the transcript, not the file.
    expect(last(ol.requests.at(-1)!.messages, 'user')!.content).toContain('Ana writes the notes');
    const card = board.tasks().find((t) => t.source?.automationId === a.id)!;
    expect(card.status).toBe('review');
    expect(card.description).toContain('call summary.docx');
    // Nothing more happens for the same files.
    await auto.tick(); await auto.tick();
    await Bun.sleep(50);
    expect(auto.runs().filter((r) => r.automationId === a.id)).toHaveLength(1);
  });

  test('a missing folder shows as a problem, not a crash', async () => {
    const { auto } = setup();
    const a = auto.save({ name: 'Gone', trigger: { kind: 'folder', folder: join(tmp('x'), 'nope') }, steps: [{ id: '', kind: 'notify' }] });
    if ('error' in a) throw new Error(a.error);
    await auto.tick();
    expect(auto.list()[0].problem).toContain('isn’t there');
  });

  test('cut out a picture, then move the original to a Done folder', async () => {
    const { auto, studio } = setup({ removeBg: async () => new Uint8Array([137, 80, 78, 71]) });
    const watch = tmp('pics');
    const done = join(tmp('done'), 'Done');
    const a = auto.save({ name: 'Cut out', trigger: { kind: 'folder', folder: watch, files: 'picture' }, steps: [{ id: '', kind: 'remove_bg' }, { id: '', kind: 'move', folder: done }, { id: '', kind: 'notify', prompt: 'Background removed from {file}' }] });
    if ('error' in a) throw new Error(a.error);
    await auto.tick();
    writeFileSync(join(watch, 'cat.jpg'), 'jpeg');
    await auto.tick(); await auto.tick();
    const [run] = await settle(auto, a.id);
    expect(run.ok).toBe(true);
    expect(existsSync(join(studio, 'Automations', 'Cut out', 'cat no background.png'))).toBe(true);
    expect(existsSync(join(done, 'cat.jpg'))).toBe(true);
    expect(existsSync(join(watch, 'cat.jpg'))).toBe(false);
  });

  test('a step that can’t work stops the run with a plain reason', async () => {
    const { auto } = setup();
    const a = auto.save({ name: 'Wrong', trigger: { kind: 'app' }, steps: [{ id: '', kind: 'transcribe' }, { id: '', kind: 'notify' }] });
    if ('error' in a) throw new Error(a.error);
    expect(auto.runNow(a.id)).toBeNull();
    const [run] = await settle(auto, a.id);
    expect(run.ok).toBe(false);
    expect(run.steps).toHaveLength(1);
    expect(run.output).toContain('recording or a video');
  });
});

describe('other triggers', () => {
  test('a finished task starts it; cards an automation made never do (no loops)', async () => {
    const sent: string[] = [];
    const { auto, board } = setup({ phoneSend: async (t) => { sent.push(t); return null; } });
    const a = auto.save({ name: 'Tell my phone', trigger: { kind: 'task_done' }, steps: [{ id: '', kind: 'ask', prompt: 'Short phone summary.' }, { id: '', kind: 'phone' }, { id: '', kind: 'card' }] });
    if ('error' in a) throw new Error(a.error);
    const t = board.addTask({ title: 'Book flights', status: 'doing' });
    board.moveTask(t.id, 'done');
    const [run] = await settle(auto, a.id);
    expect(run.ok).toBe(true);
    expect(run.event).toBe('Done: Book flights');
    expect(sent[0]).toContain('Summary of: Short phone summary.');
    const card = board.tasks().find((x) => x.source?.automationId === a.id)!;
    board.moveTask(card.id, 'done');
    await Bun.sleep(150);
    expect(auto.runs().filter((r) => r.automationId === a.id)).toHaveLength(1);
  });

  test('a label narrows which tasks count', async () => {
    const { auto, board } = setup();
    const a = auto.save({ name: 'Work only', trigger: { kind: 'task_done', label: 'work' }, steps: [{ id: '', kind: 'notify' }] });
    if ('error' in a) throw new Error(a.error);
    const home = board.addTask({ title: 'Water plants', status: 'doing', labels: ['home'] });
    board.moveTask(home.id, 'done');
    await Bun.sleep(100);
    expect(auto.runs()).toHaveLength(0);
    const work = board.addTask({ title: 'Send invoice', status: 'doing', labels: ['Work'] });
    board.moveTask(work.id, 'done');
    expect((await settle(auto, a.id))[0].ok).toBe(true);
  });

  test('a new commit is reviewed with its change', async () => {
    let head = 'aaa1111';
    const git: GitRun = async (_d, args) => {
      if (args[0] === 'rev-parse') return { ok: true, out: `${head}\n` };
      if (args[0] === 'merge-base') return { ok: true, out: '' };
      if (args[0] === 'log') return { ok: true, out: 'bbb2222 Fix the login button\n' };
      if (args[0] === 'diff') return { ok: true, out: 'diff --git a/login.ts b/login.ts\n+ if (user) login(user)\n' };
      return { ok: false, out: '' };
    };
    const { auto, board, ol } = setup({ git, reply: () => 'Looks good, but login.ts:1 has no test.' });
    const repo = tmp('repo');
    const idea = fromIdea(IDEAS.find((i) => i.id === 'review')!);
    const a = auto.save({ ...idea, trigger: { ...idea.trigger, folder: repo } });
    if ('error' in a) throw new Error(a.error);
    await Bun.sleep(30); // the first look remembers the current commit
    await auto.tick();
    expect(auto.runs()).toHaveLength(0);
    head = 'bbb2222';
    for (let i = 0; i < 4; i++) await auto.tick(); // commits are checked about once a minute
    const [run] = await settle(auto, a.id);
    expect(run.ok).toBe(true);
    expect(run.event).toBe('Commit bbb2222 Fix the login button');
    expect(last(ol.requests.at(-1)!.messages, 'user')!.content).toContain('+ if (user) login(user)');
    const card = board.tasks().find((t) => t.source?.automationId === a.id)!;
    expect(card.title).toBe('Review · Commit bbb2222 Fix the login button');
    expect(card.description).toContain('no test');
  });

  test('waking from sleep (a long gap between looks) and starting Lotus', async () => {
    const { auto } = setup();
    const a = auto.save({ name: 'Welcome back', trigger: { kind: 'wake' }, steps: [{ id: '', kind: 'notify', prompt: 'Welcome back' }] });
    if ('error' in a) throw new Error(a.error);
    auto.start();
    const [run] = await settle(auto, a.id);
    expect(run.event).toBe('Lotus started');
    await auto.tick(Date.now() + 60 * 60_000); // an hour passed between two looks
    const runs = await settle(auto, a.id, 2);
    expect(runs.map((r) => r.event)).toContain('The PC woke up');
  });

  test('on a schedule', async () => {
    const { auto, events } = setup();
    const a = auto.save({ name: 'Hourly', trigger: { kind: 'schedule', schedule: '0 * * * *' }, steps: [{ id: '', kind: 'notify', prompt: 'Tick' }] });
    if ('error' in a) throw new Error(a.error);
    await auto.tick();
    expect(auto.runs()).toHaveLength(0);
    await auto.tick(Date.now() + 2 * 3600_000);
    const [run] = await settle(auto, a.id);
    expect(run.event).toBe('On schedule');
    expect(events.some((e) => e.type === 'automation-notify' && e.body === 'Tick')).toBe(true);
  });

  test('two phone automations can’t share a word', () => {
    const { auto } = setup();
    expect('error' in auto.save({ name: 'A', trigger: { kind: 'phone', word: 'note' }, steps: [{ id: '', kind: 'notify' }] })).toBe(false);
    const b = auto.save({ name: 'B', trigger: { kind: 'phone', word: '/Note' }, steps: [{ id: '', kind: 'notify' }] });
    expect('error' in b && b.error).toContain('note');
  });
});

describe('the Local API starts automations', () => {
  test('list and run by name, with the key', async () => {
    const { auto, db } = setup();
    const a = auto.save({ name: 'From my script', trigger: { kind: 'app' }, steps: [{ id: '', kind: 'make_file', format: 'md', name: 'note' }] });
    if ('error' in a) throw new Error(a.error);
    kvApply(db, { set: { [LOCAL_API_KEY]: JSON.stringify({ enabled: false, port: 11470, key: 'k'.repeat(32) }) }, remove: [] });
    const api = new LocalApi({ db, automations: auto });
    const auth = { authorization: `Bearer ${'k'.repeat(32)}` };
    const list = await (await api.handle(new Request('http://127.0.0.1/v1/automations', { headers: auth }))).json() as { automations: { name: string }[] };
    expect(list.automations.map((x) => x.name)).toEqual(['From my script']);
    const r = await api.handle(new Request('http://127.0.0.1/v1/automations/run', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'from my script', text: 'Hello from cron' }) }));
    expect(await r.json()).toEqual({ ok: true, started: 'From my script' });
    const [run] = await settle(auto, a.id);
    expect(run.ok).toBe(true);
    expect(run.files[0].endsWith('note.md')).toBe(true);
    expect(readFileSync(run.files[0], 'utf8')).toContain('Hello from cron');
    expect((await api.handle(new Request('http://127.0.0.1/v1/automations/run', { method: 'POST', body: '{}' }))).status).toBe(401);
    expect((await api.handle(new Request('http://127.0.0.1/v1/automations/run', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'nope' }) }))).status).toBe(404);
  });
});

/** A pretend Telegram: queued updates for getUpdates, and every message the bot sent. */
function fakeTelegram() {
  const queue: unknown[] = [];
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  let id = 1;
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
      if (url.pathname.startsWith('/file/')) return new Response(new Uint8Array([1, 2, 3]));
      if (!m) return new Response('no', { status: 404 });
      if (m[1] !== 'good-token') return Response.json({ ok: false, error_code: 401, description: 'Unauthorized' });
      const body = req.headers.get('content-type')?.includes('json') ? await req.json() as Record<string, unknown> : {};
      if (m[2] === 'getUpdates') {
        if (!queue.length) await Bun.sleep(30);
        const out = queue.splice(0).map((msg) => ({ update_id: id++, message: msg }));
        return Response.json({ ok: true, result: out });
      }
      if (m[2] === 'getFile') return Response.json({ ok: true, result: { file_path: 'voice/file_1.oga', file_size: 3 } });
      sent.push({ method: m[2], body });
      return Response.json({ ok: true, result: {} });
    },
  });
  stops.push(() => server.stop(true));
  const msg = (text: string, chat = 42, extra: Record<string, unknown> = {}) => queue.push({ message_id: id, date: Math.floor(Date.now() / 1000), text, chat: { id: chat, type: 'private' }, from: { id: chat, username: 'filipe' }, ...extra });
  const texts = () => sent.filter((s) => s.method === 'sendMessage').map((s) => String(s.body.text));
  return { url: `http://127.0.0.1:${server.port}`, msg, sent, texts };
}

const waitFor = async (fn: () => boolean, what: string) => { for (let i = 0; i < 400; i++) { if (fn()) return; await Bun.sleep(15); } throw new Error(`timed out: ${what}`); };

describe('the phone: Telegram', () => {
  test('pairs with the code, then answers only that person: questions, /add, /tasks, automation words, voice notes', async () => {
    const tg = fakeTelegram();
    const s = setup({ reply: (p) => (p.includes('capital') ? 'Lisbon.' : 'Tidied note') , transcribe: async () => 'what is the capital of Portugal' });
    const phone = new PhoneService({ db: s.db, studio: s.studio, board: s.board, automations: s.auto, broadcast: () => undefined, fetch, telegramApi: tg.url, pollSeconds: 0 });
    stops.push(() => phone.stop());
    const note = s.auto.save({ ...fromIdea(IDEAS.find((i) => i.id === 'phone-note')!), steps: [{ id: '', kind: 'make_file', format: 'md', name: 'Phone note' }] });
    if ('error' in note) throw new Error(note.error);
    phone.set({ guests: false, telegram: { on: true, token: 'good-token' } }); // 0.35.1: owner only, as in 0.34
    const code = phone.status().code;
    expect(code).toMatch(/^\d{6}$/);
    tg.msg('hello?');
    await waitFor(() => tg.texts().length >= 1, 'asked for the code');
    expect(tg.texts()[0]).toContain('pairing code');
    tg.msg(`/start ${code}`);
    await waitFor(() => phone.status().telegram.paired, 'paired');
    expect(phone.status().telegram.who).toBe('@filipe');
    expect(readPhone(s.db).telegram.chatId).toBe(42);
    tg.msg('What is the capital of Portugal?');
    await waitFor(() => tg.texts().includes('Lisbon.'), 'answered');
    tg.msg('/add Buy milk');
    await waitFor(() => s.board.tasks().some((t) => t.title === 'Buy milk' && t.assignee === 'me'), 'task added');
    tg.msg('/tasks');
    await waitFor(() => tg.texts().some((t) => t.includes('• Buy milk')), 'tasks listed');
    tg.msg('note call the dentist');
    const [run] = await settle(s.auto, note.id);
    expect(readFileSync(run.files[0], 'utf8')).toContain('call the dentist');
    tg.msg('let me in', 99); // someone else
    tg.msg('', 42, { text: undefined, voice: { file_id: 'v1' } });
    await waitFor(() => tg.texts().filter((t) => t === 'Lisbon.').length >= 2, 'voice note answered');
    expect(tg.texts().some((t) => t.includes('what is the capital of Portugal'))).toBe(true);
    expect(tg.sent.filter((x) => x.body.chat_id !== undefined).every((x) => x.body.chat_id === 42)).toBe(true);
    // Sending from an automation step.
    expect(await phone.send('## Done\n- **one**')).toBeNull();
    expect(tg.texts().at(-1)).toBe('Done\n• one');
    // A wrong key says so.
    phone.set({ telegram: { token: 'bad' } });
    await waitFor(() => phone.status().telegram.state === 'error', 'wrong key');
    expect(phone.status().telegram.error).toContain('BotFather');
    expect(phone.status().telegram.paired).toBe(false); // a new bot pairs again
  });

  test('privacy mode pauses the bots and sending', async () => {
    const tg = fakeTelegram();
    const s = setup();
    const phone = new PhoneService({ db: s.db, studio: s.studio, board: s.board, automations: s.auto, broadcast: () => undefined, fetch, telegramApi: tg.url, pollSeconds: 0 });
    stops.push(() => phone.stop());
    kvApply(s.db, { set: { [PHONE_KEY]: JSON.stringify({ telegram: { on: true, token: 'good-token', chatId: 42 }, code: '123456' }) }, remove: [] });
    kvApply(s.db, { set: { 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', selectedModel: 'fake', privacyMode: true }) }, remove: [] });
    phone.apply();
    expect(phone.status().telegram.state).toBe('paused');
    expect(await phone.send('hi')).toContain('Privacy mode');
  });

  test('the pairing code must be the whole short message', () => {
    expect(isPairing('/start 123456', '123456')).toBe(true);
    expect(isPairing('123456', '123456')).toBe(true);
    expect(isPairing('1234567', '123456')).toBe(false);
    expect(isPairing(`a long message that mentions 123456 somewhere in the middle of it`, '123456')).toBe(false);
  });
});

describe('the phone: Discord', () => {
  test('connects to the gateway, pairs from a direct message and answers', async () => {
    const posts: { path: string; body: string }[] = [];
    let sock: { send: (s: string) => void } | null = null;
    let identified: Record<string, unknown> | null = null;
    const server = Bun.serve({
      port: 0, hostname: '127.0.0.1',
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/ws') return srv.upgrade(req) ? undefined : new Response('no', { status: 400 });
        if (req.headers.get('authorization') !== 'Bot dc-token') return Response.json({ message: '401: Unauthorized' }, { status: 401 });
        if (url.pathname === '/api/gateway/bot') return Response.json({ url: `ws://127.0.0.1:${srv.port}/ws` });
        posts.push({ path: url.pathname, body: await req.text() });
        return Response.json({ id: 'm1' });
      },
      websocket: {
        open(ws) { sock = ws; ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } })); },
        message(ws, m) { const p = JSON.parse(String(m)); if (p.op === 2) { identified = p.d; ws.send(JSON.stringify({ op: 0, s: 1, t: 'READY', d: {} })); } },
      },
    });
    stops.push(() => server.stop(true));
    const s = setup({ reply: () => 'Hi from Lotus.' });
    const phone = new PhoneService({ db: s.db, studio: s.studio, board: s.board, automations: s.auto, broadcast: () => undefined, fetch, discordApi: `http://127.0.0.1:${server.port}/api` });
    stops.push(() => phone.stop());
    phone.set({ guests: false, discord: { on: true, token: 'dc-token' } });
    await waitFor(() => phone.status().discord.state === 'waiting', 'gateway ready');
    expect(identified!.token).toBe('dc-token');
    const dm = (content: string, author = 'u1', guild?: string) => sock!.send(JSON.stringify({ op: 0, s: 2, t: 'MESSAGE_CREATE', d: { id: 'x', channel_id: 'c1', content, author: { id: author, username: 'filipe' }, ...(guild ? { guild_id: guild } : {}) } }));
    dm(phone.status().code);
    await waitFor(() => phone.status().discord.paired, 'paired');
    dm('hello there');
    await waitFor(() => posts.some((p) => p.body.includes('Hi from Lotus.')), 'answered');
    dm('in a server', 'u1', 'g1');
    dm('a stranger', 'u2');
    await Bun.sleep(100);
    const sent = posts.filter((p) => p.path.endsWith('/messages'));
    expect(sent.every((p) => p.path === '/api/channels/c1/messages')).toBe(true);
    expect(sent.some((p) => p.body.includes('stranger') || p.body.includes('server'))).toBe(false);
    expect(await phone.send('From an automation')).toBeNull();
    expect(posts.at(-1)!.body).toContain('From an automation');
  });
});

test('the core answers the new RPC methods', async () => {
  const { startServer } = await import('../src/server');
  const db = openDb(tmp('srv'));
  dbs.push(db);
  const studio = tmp('srv-studio');
  const token = 't'.repeat(40);
  const srv = startServer({ db, studio, token, scheduler: false, origins: ['http://test'] });
  stops.push(() => srv.stop(true));
  const call = async (m: string, a: Record<string, unknown> = {}) => (await (await fetch(`http://127.0.0.1:${srv.port}/v1/rpc/${m}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(a) })).json() as { result: any }).result; // eslint-disable-line @typescript-eslint/no-explicit-any
  const saved = await call('automation_save', { automation: { name: 'Hello', trigger: { kind: 'app' }, steps: [{ kind: 'notify' }] } });
  expect(saved.id).toBeTruthy();
  expect((await call('automations_get')).list.map((a: { name: string }) => a.name)).toEqual(['Hello']);
  expect((await call('automation_save', { automation: { name: '', trigger: { kind: 'app' }, steps: [] } })).error).toBeTruthy();
  const st = await call('phone_status');
  expect(st.telegram.state).toBe('off');
  expect(JSON.stringify(st)).not.toContain('token":"');
  await call('automation_remove', { id: saved.id });
  expect((await call('automations_get')).list).toHaveLength(0);
  void mkdirSync; void readdirSync;
});
