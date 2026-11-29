// 0.33 "Agents that do more": the locked box for code, git commits and pull requests, "Break this down",
// one-off jobs from chat, and the pure helpers behind skills, sources, documents and memory.

import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db';
import { kvApply } from '../src/kv';
import { AgentService } from '../src/agent/service';
import { BoardService, parseCards } from '../src/scheduler';
import type { ToolCtx } from '../src/agent/types';
import { cleanEnv, diffSnaps, langOf, readTouchLog, runCode, runSummary, tidyErr } from '../src/sandbox';
import { codeRun, codeResultText } from '../src/tools/code';
import { __setGitIO, branchName, gitCommit, gitPr, gitStatus, githubRepo, statusLines, type GitIO } from '../src/tools/git';
import { routineOnce } from '../src/tools/routines';
import { describeCron, nextRun, onceAt, onceSchedule, validateCron } from '../../src/tasks/cron';
import { parseWhen } from '../../src/tasks/when';
import { fakeOllama, last } from './fakes';

const dirs: string[] = [];
const stops: (() => void)[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v33-${p}-`)); dirs.push(d); return d; };
afterAll(() => { stops.forEach((s) => s()); dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }); });

const hasPython = !!(Bun.which('python3') ?? Bun.which('python'));

describe('the locked box (sandbox.ts)', () => {
  test('code block tags map to languages', () => {
    expect(langOf('py')).toBe('python');
    expect(langOf('TypeScript')).toBe('typescript');
    expect(langOf('node')).toBe('javascript');
    expect(langOf('bash')).toBe('shell');
    expect(langOf('pwsh')).toBe('powershell');
    expect(langOf('rust')).toBeNull();
  });

  test('the code gets a clean environment: no keys, HOME and TEMP inside the box', () => {
    const env = cleanEnv({ PATH: '/bin', OPENAI_API_KEY: 'sk-x', GITHUB_TOKEN: 'g', HOME: '/home/me', AWS_SECRET_ACCESS_KEY: 'a' }, '/box', true);
    expect(env.PATH).toBe('/bin');
    expect(env.HOME).toBe('/box');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.HTTPS_PROXY).toBe('http://127.0.0.1:9');
    expect(cleanEnv({}, '/box', false).HTTPS_PROXY).toBeUndefined();
  });

  test('JavaScript runs on the Bun inside lotusd; writes outside its folder, going online and other programs are refused and listed', async () => {
    const studio = tmp('studio');
    const outside = join(tmp('outside'), 'x.txt');
    const r = await runCode({ studio, lang: 'javascript', code: `
      import fs from 'node:fs';
      fs.writeFileSync('result.txt', String(6 * 7));
      try { fs.writeFileSync(${JSON.stringify(outside)}, 'no'); } catch (e) { console.log('write:', e.code); }
      try { await fetch('https://example.com'); } catch (e) { console.log('net:', e.message.includes('offline')); }
      try { require('node:child_process').execSync('echo hi'); } catch (e) { console.log('prog:', e.code); }
      console.log('home', process.env.HOME === process.cwd());
    ` });
    expect(r.ok).toBe(true);
    expect(r.stdout).toContain('write: EPERM');
    expect(r.stdout).toContain('net: true');
    expect(r.stdout).toContain('prog: EPERM');
    expect(r.stdout).toContain('home true');
    expect(existsSync(outside)).toBe(false);
    expect(readFileSync(join(studio, r.folder, 'result.txt'), 'utf8')).toBe('42');
    expect(r.touched).toContainEqual({ path: 'result.txt', change: 'created', bytes: 2 });
    expect(r.touched.some((t) => t.change === 'blocked' && t.why === 'write outside its folder' && t.path === outside)).toBe(true);
    expect(r.touched.some((t) => t.change === 'blocked' && t.why === 'go online' && t.path === 'example.com')).toBe(true);
    expect(r.touched.some((t) => t.change === 'blocked' && t.why === 'start other programs')).toBe(true);
    expect(runSummary(r)).toMatch(/^Done in [\d.]+ s · made 1 file · 3 things refused$/);
  });

  test('TypeScript works too, and a time limit stops code that never ends', async () => {
    const r = await runCode({ studio: tmp('studio'), lang: 'typescript', code: 'const n: number = 21; console.log(n * 2); for (;;) {}', timeoutMs: 1200 });
    expect(r.stdout.trim()).toBe('42');
    expect(r.timedOut).toBe(true);
    expect(r.ok).toBe(false);
    expect(runSummary(r)).toContain('time limit');
  });

  test.skipIf(!hasPython)('Python: same rules, and the traceback points at the user’s own lines', async () => {
    const r = await runCode({ studio: tmp('studio'), lang: 'python', code: 'print(sum(range(10)))\nopen("out.csv", "w").write("a,b\\n")\ntry:\n    open("/etc/lotus-x", "w")\nexcept PermissionError as e:\n    print("refused")\nraise ValueError("boom")\n' });
    expect(r.stdout).toContain('45');
    expect(r.stdout).toContain('refused');
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('File "main.py", line 7');
    expect(r.stderr).not.toContain('guard.py');
    expect(r.stderr).toContain('ValueError: boom');
    expect(r.touched.some((t) => t.path === 'out.csv' && t.change === 'created')).toBe(true);
  });

  test('changes and the touch log read as plain lists', () => {
    const a = new Map([['a.txt', { size: 1, hash: 'x' }], ['b.txt', { size: 1, hash: 'y' }]]);
    const b = new Map([['a.txt', { size: 2, hash: 'z' }], ['c.png', { size: 9, hash: 'q' }]]);
    expect(diffSnaps(a, b)).toEqual([{ path: 'a.txt', change: 'changed', bytes: 2 }, { path: 'b.txt', change: 'deleted' }, { path: 'c.png', change: 'created', bytes: 9 }]);
    const log = ['{"change":"read","path":"/box/data.csv"}', '{"change":"read","path":"/box/data.csv"}', '{"change":"read","path":"/box/.lotus/guard.cjs"}', '{"change":"blocked","path":"api.x.com","why":"go online"}', 'junk'].join('\n');
    expect(readTouchLog(log, '/box')).toEqual([{ path: 'data.csv', change: 'read' }, { path: 'api.x.com', change: 'blocked', why: 'go online' }]);
    expect(tidyErr('Traceback (most recent call last):\n  File "/box/.lotus/guard.py", line 99, in <module>\n    runpy.run_path(x)\n    ~~~~^^^\n  File "/box/main.py", line 2\nValueError: x', '/box')).toBe('Traceback (most recent call last):\n  File "main.py", line 2\nValueError: x');
    // The same box spelled another way (macOS /private/var, Windows short names): still cut.
    expect(tidyErr('  File "/private/var/t/Sandbox/box-1-ab/main.py", line 7', '/var/t/Sandbox/box-1-ab')).toBe('File "main.py", line 7');
    expect(tidyErr('  File "C:\\Users\\runneradmin\\T\\box-2-cd\\main.py", line 1', 'C:\\Users\\RUNNER~1\\T\\box-2-cd')).toBe('File "main.py", line 1');
  });

  test('code.run: the model gets the output and what was touched; inputs are copies; shell always asks', async () => {
    const studio = tmp('studio');
    const folder = tmp('docs');
    writeFileSync(join(folder, 'nums.txt'), '1\n2\n3\n');
    const ctx = { studio, folders: [folder, studio], signal: new AbortController().signal, kvGet: () => null, progress: () => undefined } as unknown as ToolCtx;
    const r = await codeRun.run({ language: 'js', code: "const fs = require('fs'); const s = fs.readFileSync('nums.txt','utf8').split('\\n').filter(Boolean).map(Number).reduce((a,b)=>a+b,0); console.log('sum', s); fs.writeFileSync('nums.txt', 'changed');", inputs: [join(folder, 'nums.txt')] }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('sum 6');
    expect(r.text).toContain('Changed: nums.txt');
    expect(readFileSync(join(folder, 'nums.txt'), 'utf8')).toBe('1\n2\n3\n'); // the original is untouched
    expect(codeRun.destructive!({ language: 'bash', code: 'ls' }, ctx)).toContain('outside the locked box');
    expect(codeRun.destructive!({ language: 'python', code: 'print(1)' }, ctx)).toBeNull();
    const bad = await codeRun.run({ language: 'js', code: 'x', inputs: ['/etc/passwd'] }, ctx);
    expect(bad.ok).toBe(false);
    expect(codeResultText({ ok: true, lang: 'javascript', exitCode: 0, stdout: '', stderr: '', timedOut: false, stopped: false, cut: false, ms: 10, folder: 'Sandbox/b', touched: [], offline: true, media: [] })).toContain('(it printed nothing)');
  });
});

describe('git tools', () => {
  test('pure helpers: branch names, GitHub addresses, status lines', () => {
    expect(branchName('feat: Add the login page!')).toBe('lotus/add-the-login-page');
    expect(branchName('', new Date('2026-11-29T10:00:00Z'))).toBe('lotus/changes-2026-11-29');
    expect(githubRepo('https://github.com/filipesilva0/Lotus.git')).toBe('filipesilva0/Lotus');
    expect(githubRepo('git@github.com:me/site.git')).toBe('me/site');
    expect(githubRepo('https://gitlab.com/me/site.git')).toBeNull();
    expect(statusLines(' M src/a.ts\n?? new.md\n D old.txt\nR  x.ts -> y.ts\n')).toEqual([{ path: 'src/a.ts', state: 'changed' }, { path: 'new.md', state: 'new' }, { path: 'old.txt', state: 'deleted' }, { path: 'y.ts', state: 'renamed' }]);
  });

  test.skipIf(!Bun.which('git'))('status and commit in a real project folder; nothing outside the allowed folders', async () => {
    const repo = tmp('repo');
    const run = (...a: string[]) => Bun.spawnSync(['git', ...a], { cwd: repo });
    run('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'one');
    const ctx = { folders: [repo], signal: new AbortController().signal } as unknown as ToolCtx;
    const st = await gitStatus.run({}, ctx);
    expect(st.ok).toBe(true);
    expect(st.text).toContain('new: a.txt');
    const c = await gitCommit.run({ message: 'Add a.txt' }, ctx);
    expect(c.ok).toBe(true);
    expect(c.summary).toMatch(/^Saved 1 file · [0-9a-f]{7}/);
    expect(Bun.spawnSync(['git', 'log', '-1', '--format=%s'], { cwd: repo }).stdout.toString().trim()).toBe('Add a.txt');
    const again = await gitCommit.run({ message: 'Nothing' }, ctx);
    expect(again.summary).toBe('Nothing to commit');
    const elsewhere = await gitStatus.run({ path: tmp('other') }, ctx);
    expect(elsewhere.ok).toBe(false);
    expect(gitCommit.risk).toBe('risky');
    expect(gitPr.risk).toBe('risky');
  });

  test('a pull request: never from main (a new branch first), with gh when there is one, else a link', async () => {
    const calls: string[][] = [];
    const fake = (gh: boolean): GitIO => ({
      which: (n) => (n === 'git' ? '/usr/bin/git' : n === 'gh' && gh ? '/usr/bin/gh' : null),
      async run(cmd) {
        calls.push(cmd.slice(1));
        const a = cmd.slice(1).join(' ');
        if (a === 'rev-parse --show-toplevel') return { code: 0, out: '/p\n', err: '' };
        if (a === 'remote get-url origin') return { code: 0, out: 'https://github.com/me/app.git\n', err: '' };
        if (a === 'branch --show-current') return { code: 0, out: 'main\n', err: '' };
        if (a.startsWith('symbolic-ref')) return { code: 0, out: 'origin/main\n', err: '' };
        if (a.startsWith('rev-parse --verify')) return { code: 1, out: '', err: '' };
        if (a.startsWith('pr create')) return { code: 0, out: 'https://github.com/me/app/pull/7\n', err: '' };
        return { code: 0, out: '', err: '' };
      },
    });
    const ctx = { folders: [tmp('p')], signal: new AbortController().signal } as unknown as ToolCtx;
    __setGitIO(fake(true));
    const r = await gitPr.run({ title: 'Fix the header', body: 'Why' }, ctx);
    expect(r.ok).toBe(true);
    expect(r.data?.url).toBe('https://github.com/me/app/pull/7');
    expect(calls).toContainEqual(['switch', '-c', 'lotus/fix-the-header']);
    expect(calls).toContainEqual(['push', '-u', 'origin', 'lotus/fix-the-header']);
    expect(calls.find((c) => c[0] === 'pr')).toEqual(['pr', 'create', '--repo', 'me/app', '--head', 'lotus/fix-the-header', '--base', 'main', '--title', 'Fix the header', '--body', 'Why']);
    calls.length = 0;
    __setGitIO(fake(false));
    const r2 = await gitPr.run({ title: 'Fix the header' }, ctx);
    expect(r2.data?.url).toBe('https://github.com/me/app/compare/main...lotus%2Ffix-the-header?expand=1');
    expect(r2.data?.needsClick).toBe(true);
    __setGitIO(null);
  });
});

describe('one-off jobs: "do this at 6 pm"', () => {
  // Sunday 29 November 2026, 15:20 local time
  const now = new Date(2026, 10, 29, 15, 20);
  const at = (s: string) => { const w = parseWhen(s, now); if ('error' in w) throw new Error(w.error); return w.at; };
  const hm = (d: Date) => `${d.getDate()}/${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

  test('times as people write them', () => {
    expect(hm(at('6 pm'))).toBe('29/11 18:00');
    expect(hm(at('at 6:30pm'))).toBe('29/11 18:30');
    expect(hm(at('18:00'))).toBe('29/11 18:00');
    expect(hm(at('9am'))).toBe('30/11 09:00'); // already passed today → tomorrow
    expect(hm(at('tomorrow at 9'))).toBe('30/11 09:00');
    expect(hm(at('tomorrow morning'))).toBe('30/11 09:00');
    expect(hm(at('tonight'))).toBe('29/11 20:00');
    expect(hm(at('in 20 minutes'))).toBe('29/11 15:40');
    expect(hm(at('in 2 hours'))).toBe('29/11 17:20');
    expect(hm(at('in an hour'))).toBe('29/11 16:20');
    expect(hm(at('friday 10am'))).toBe('4/12 10:00');
    expect(hm(at('next saturday 9:00'))).toBe('5/12 09:00');
    expect(hm(at('next sunday'))).toBe('6/12 09:00');
    expect(hm(at('on monday at 6'))).toBe('30/11 18:00');
    expect(hm(at('2026-12-01 14:30'))).toBe('1/12 14:30');
    expect(hm(at('1 Dec 9am'))).toBe('1/12 09:00');
    expect(hm(at('Dec 24 at 8pm'))).toBe('24/12 20:00');
    expect('error' in parseWhen('today at 9am', now)).toBe(true);
    expect('error' in parseWhen('whenever', now)).toBe(true);
  });

  test('"@once" schedules: valid, run once, described in words', () => {
    const t = new Date(2026, 10, 29, 18, 0).getTime();
    const s = onceSchedule(t);
    expect(onceAt(s)).toBe(t);
    expect(validateCron(s)).toBeNull();
    expect(nextRun(s, now)?.getTime()).toBe(t);
    expect(nextRun(s, new Date(t + 1000))).toBeNull();
    expect(describeCron(s, now)).toBe('Once · Today 18:00');
    expect(describeCron(onceSchedule(new Date(2026, 11, 4, 10, 0)), now)).toBe('Once · Fri 4 Dec 10:00');
  });

  test('routine.once saves a one-off job that catches up if Lotus was closed', async () => {
    const saved: unknown[] = [];
    const ctx = { kvGet: () => null, kvSet: (_k: string, v: string) => saved.push(...JSON.parse(v)) } as unknown as ToolCtx;
    const r = await routineOnce.run({ instructions: 'Remind the user to call Ana', when: 'in 30 minutes' }, ctx);
    expect(r.ok).toBe(true);
    const rt = saved[0] as { name: string; schedule: string; catchUp: boolean; action: string; nextRun: number };
    expect(rt.name).toBe('call Ana');
    expect(onceAt(rt.schedule)).toBe(rt.nextRun);
    expect(rt.catchUp).toBe(true);
    expect(rt.action).toBe('card');
    expect((await routineOnce.run({ instructions: 'x', when: 'someday' }, ctx)).ok).toBe(false);
  });

  test('the scheduler runs it when due and then switches it off', async () => {
    const ol = fakeOllama(() => ({ content: 'Time to call Ana.' }));
    stops.push(ol.stop);
    const db = openDb(tmp('db'));
    kvApply(db, { set: { 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', imageEngine: 'comfyui', selectedModel: 'fake', agentTools: false }), 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }) }, remove: [] });
    const agent = new AgentService({ db, studio: tmp('studio'), broadcast: () => undefined });
    const board = new BoardService({ db, agent, broadcast: () => undefined });
    agent.board = board;
    const r = board.addRoutine({ name: 'Call Ana', prompt: 'Remind the user to call Ana', schedule: onceSchedule(Date.now() + 60_000), action: 'card', catchUp: true });
    if (typeof r === 'string') throw new Error(r);
    expect(board.due(Date.now())).toHaveLength(0);
    expect(board.due(Date.now() + 120_000).map((x) => x.id)).toEqual([r.id]);
    board.runRoutine(r.id, true);
    for (let i = 0; i < 200 && board.routines().find((x) => x.id === r.id)?.enabled; i++) await Bun.sleep(20);
    const done = board.routines().find((x) => x.id === r.id)!;
    expect(done.enabled).toBe(false);
    expect(done.runs[0]?.ok).toBe(true);
    expect(board.tasks().some((t) => t.description.includes('Time to call Ana.'))).toBe(true);
    board.stop();
  });
});

describe('Break this down', () => {
  test('cards from JSON or a list', () => {
    expect(parseCards('Sure! {"cards":[{"title":"Book the venue","details":"A room for 20","who":"me"},{"title":"Write the invite","who":"lotus"},{"title":"Write the invite"}]}')).toEqual([
      { title: 'Book the venue', details: 'A room for 20', who: 'me' }, { title: 'Write the invite', details: '', who: 'lotus' }]);
    expect(parseCards('1. Draft the plan\n2. Check the budget\n3. Send it').map((c) => c.title)).toEqual(['Draft the plan', 'Check the budget', 'Send it']);
  });

  test('a big task becomes cards in order, each blocking the next, all blocking the big one', async () => {
    const ol = fakeOllama((ms) => ({ content: last(ms, 'user')!.content.includes('Split this task') ? '{"cards":[{"title":"Pick a date","who":"me"},{"title":"Write the guest list","who":"lotus"},{"title":"Send the invites","who":"lotus"}]}' : 'x' }));
    stops.push(ol.stop);
    const db = openDb(tmp('db'));
    kvApply(db, { set: { 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', imageEngine: 'comfyui', selectedModel: 'fake' }), 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }) }, remove: [] });
    const agent = new AgentService({ db, studio: tmp('studio'), broadcast: () => undefined });
    const board = new BoardService({ db, agent, broadcast: () => undefined });
    agent.board = board;
    const big = board.addTask({ title: 'Plan the party', status: 'todo', assignee: 'me', priority: 'high', labels: ['home'] });
    const r = await board.breakDown(big.id);
    if ('error' in r) throw new Error(r.error);
    expect(r.ids).toHaveLength(3);
    const all = board.tasks();
    const cards = r.ids.map((id) => all.find((t) => t.id === id)!);
    expect(cards.map((c) => c.title)).toEqual(['Pick a date', 'Write the guest list', 'Send the invites']);
    expect(cards.map((c) => c.assignee)).toEqual(['me', 'lotus', 'lotus']);
    expect(cards.every((c) => c.priority === 'high' && c.labels.includes('home'))).toBe(true);
    expect(cards[0].links).toContainEqual({ type: 'blocks', to: cards[1].id });
    expect(cards[1].links).toContainEqual({ type: 'blocks', to: cards[2].id });
    expect(cards.every((c) => c.links.some((l) => l.type === 'blocks' && l.to === big.id))).toBe(true);
    expect(all.find((t) => t.id === big.id)!.log.some((l) => l.text.startsWith('Broken down into 3 cards'))).toBe(true);
    expect(await board.breakDown('nope')).toEqual({ error: 'Task not found.' });
    board.stop();
  });
});

describe('the locked box behind a linked folder (macOS keeps temp folders behind /var → /private/var)', () => {
  test.skipIf(process.platform === 'win32')('code still runs, and its folder and errors name the box plainly', async () => {
    const real = tmp('linked');
    const link = `${real}-link`;
    require('node:fs').symlinkSync(real, link);
    dirs.push(link);
    const r = await runCode({ studio: link, lang: 'javascript', code: "import fs from 'node:fs'; fs.writeFileSync('result.txt', '42'); console.log('ok')" });
    expect(r.ok).toBe(true);
    expect(r.folder.startsWith('Sandbox/box-')).toBe(true);
    expect(r.touched).toEqual([{ path: 'result.txt', change: 'created', bytes: 2 }]);
  });
});
