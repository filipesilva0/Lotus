// 0.48 Work's coding mode: Work with a code project works like a coding agent (coding.ts): the project
// folder, a short coding tool list, a coding prompt with a file map, long turns, 80 steps, files.write
// replaces by default, files.delete / files.move, and one "nothing changed yet" check.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db';
import { kvApply, kvGet } from '../src/kv';
import { AgentService } from '../src/agent/service';
import { getRun } from '../src/agent/runs';
import { CODING_MAX_TURNS, CODING_TOOLS, codingFolder, codingPrompt, looksLikeCode, projectOutline } from '../src/agent/coding';
import { CODING_TURN_TOKENS, NO_CHANGE_NOTE } from '../src/agent/loop';
import { __clearCapCache } from '../src/agent/llm';
import { filesDelete, filesMove, filesWrite } from '../src/tools/files';
import type { ToolCtx } from '../src/agent/types';
import { fakeOllama, last } from './fakes';

const dirs: string[] = [];
const tmp = (tag: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `lotus-coding-${tag}-`))); dirs.push(d); return d; };
const stops: (() => void)[] = [];
afterAll(() => { stops.forEach((s) => s()); dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }); });

const put = (root: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); }
  return root;
};
const ctxFor = (folders: string[], coding = false) => ({ folders, coding, signal: new AbortController().signal, progress: () => undefined } as unknown as ToolCtx);

describe('when Work codes', () => {
  const studio = tmp('studio');
  const app = put(tmp('app'), { 'package.json': '{"name":"x"}', 'src/cart.js': 'export const total = () => 0;\n' });
  const scripts = put(tmp('scripts'), { 'sum.py': 'print(1)\n' });
  const office = put(tmp('office'), { 'report.docx': 'x', 'budget.xlsx': 'x', 'notes.md': 'x', 'macro.py': 'print(1)' });
  const allowed = [app, scripts, office, studio];
  const pick = (o: Partial<Parameters<typeof codingFolder>[0]>) => codingFolder({ workId: 'w1', folders: [], allowed, studio, said: '', ...o });

  test('a code project (project file, or more code than documents) is coding; documents are not', () => {
    expect(looksLikeCode(app)).toBe(true);
    expect(looksLikeCode(scripts)).toBe(true);
    expect(looksLikeCode(office)).toBe(false);
    expect(pick({ folders: [app] })).toBe(app);
    expect(pick({ folders: [scripts] })).toBe(scripts);
    expect(pick({ folders: [office], said: 'Write a summary of the report' })).toBeNull();
    // A few scripts among documents: coding only when the request is about code.
    expect(pick({ folders: [office], said: 'Fix the bug in macro.py' })).toBe(office);
  });

  test('only Work, only with a folder, never the Lotus Studio folder; the user can force it on or off', () => {
    expect(pick({ workId: undefined, folders: [app] })).toBeNull();
    expect(pick({ folders: [] , said: 'make a snake game' })).toBeNull();
    expect(pick({ folders: [studio] })).toBeNull();
    expect(pick({ folders: [app], force: false })).toBeNull();
    expect(pick({ folders: [office], force: true })).toBe(office);
    // A folder the run may not use is never picked.
    expect(pick({ folders: [tmp('elsewhere')], force: true })).toBeNull();
  });

  test('the coding prompt names the folder and maps its files, skipping node_modules and .git', () => {
    put(app, { 'node_modules/dep/index.js': 'x', '.git/HEAD': 'ref' });
    const map = projectOutline(app);
    expect(map).toContain('package.json');
    expect(map).toContain('src/cart.js');
    expect(map).not.toContain('node_modules');
    expect(map).not.toContain('HEAD');
    const p = codingPrompt(app);
    expect(p).toContain(app);
    expect(p).toContain('files.edit');
    expect(p).toContain('git repository');
    expect(projectOutline(tmp('empty'))).toBe('(the folder is empty)');
    // A big project is cut, and says how much more there is.
    const big = tmp('big');
    for (let i = 0; i < 30; i++) put(big, { [`f${String(i).padStart(2, '0')}.js`]: 'x' });
    expect(projectOutline(big, 10)).toContain('… and 20 more');
  });
});

describe('coding tools', () => {
  test('files.write replaces by default in coding mode, and still refuses by default elsewhere', async () => {
    const d = put(tmp('w'), { 'a.js': 'old' });
    const chat = await filesWrite.run({ path: 'a.js', content: 'new' }, ctxFor([d]));
    expect(chat.ok).toBe(false);
    expect(readFileSync(join(d, 'a.js'), 'utf8')).toBe('old');
    const coding = await filesWrite.run({ path: 'a.js', content: 'new' }, ctxFor([d], true));
    expect(coding.ok).toBe(true);
    expect(readFileSync(join(d, 'a.js'), 'utf8')).toBe('new');
    // Asking for create still means create.
    expect((await filesWrite.run({ path: 'a.js', content: 'x', mode: 'create' }, ctxFor([d], true))).ok).toBe(false);
    // Blanking a file is still destructive (always asks), now with the coding default too.
    expect(filesWrite.destructive!({ path: 'a.js', content: '  ' }, ctxFor([d], true))).toContain('empties');
    expect(filesWrite.destructive!({ path: 'a.js', content: '  ' }, ctxFor([d]))).toBeNull();
  });

  test('files.delete: a file or an empty folder, never an allowed folder itself or outside', async () => {
    const d = put(tmp('del'), { 'old.js': 'x', 'keep/a.js': 'y' });
    mkdirSync(join(d, 'empty'));
    const ctx = ctxFor([d], true);
    expect(filesDelete.touches!({ path: 'old.js' }, ctx)).toEqual([join(d, 'old.js')]);
    expect((await filesDelete.run({ path: 'old.js' }, ctx)).ok).toBe(true);
    expect(existsSync(join(d, 'old.js'))).toBe(false);
    expect((await filesDelete.run({ path: 'old.js' }, ctx)).summary).toBe('No such file');
    expect((await filesDelete.run({ path: 'keep' }, ctx)).summary).toBe('Folder not empty');
    expect((await filesDelete.run({ path: 'empty' }, ctx)).ok).toBe(true);
    expect((await filesDelete.run({ path: '.' }, ctx)).ok).toBe(false);
    expect(existsSync(d)).toBe(true);
    expect((await filesDelete.run({ path: join(tmp('out'), 'x') }, ctx)).ok).toBe(false);
  });

  test('files.move renames and moves, makes folders, and never replaces a file', async () => {
    const d = put(tmp('mv'), { 'utils.js': 'u', 'b.js': 'b' });
    const ctx = ctxFor([d], true);
    expect(filesMove.touches!({ from: 'utils.js', to: 'lib/helpers.js' }, ctx)).toEqual([join(d, 'utils.js'), join(d, 'lib/helpers.js')]);
    const r = await filesMove.run({ from: 'utils.js', to: 'lib/helpers.js' }, ctx);
    expect(r.ok).toBe(true);
    expect(readFileSync(join(d, 'lib/helpers.js'), 'utf8')).toBe('u');
    expect(existsSync(join(d, 'utils.js'))).toBe(false);
    expect((await filesMove.run({ from: 'b.js', to: 'lib/helpers.js' }, ctx)).summary).toBe('Already exists');
    expect(readFileSync(join(d, 'lib/helpers.js'), 'utf8')).toBe('u');
    expect((await filesMove.run({ from: 'nope.js', to: 'x.js' }, ctx)).summary).toBe('No such file');
    expect((await filesMove.run({ from: 'b.js', to: join(tmp('out2'), 'b.js') }, ctx)).ok).toBe(false);
  });

  test('a coding run gets the short tool list; Chat and other Work never get delete or rename', () => {
    const db = openDb(tmp('tools'));
    kvApply(db, { set: { 'lotus.settings.v1': JSON.stringify({ computerUse: true, browserUse: true }) }, remove: [] });
    const svc = new AgentService({ db, studio: tmp('tools-s'), broadcast: () => undefined });
    const coding = svc.toolsFor({ workId: 'w', web: true, memoryOn: true, coding: true }).map((t) => t.name);
    expect(coding.every((n) => CODING_TOOLS.has(n))).toBe(true);
    expect(coding).toEqual(expect.arrayContaining(['files.read', 'files.edit', 'files.write', 'files.delete', 'files.move', 'files.search', 'plan.set', 'ask.user']));
    expect(coding.length).toBeLessThanOrEqual(CODING_TOOLS.size);
    const work = svc.toolsFor({ workId: 'w', web: true, memoryOn: true }).map((t) => t.name);
    expect(work.length).toBeGreaterThan(coding.length * 2);
    expect(work).not.toContain('files.delete');
    expect(svc.toolsFor({ web: true }).map((t) => t.name)).not.toContain('files.move');
  });
});

describe('a coding run end to end', () => {
  test('works in the project, says so, writes long turns, and is sent back once when nothing changed', async () => {
    __clearCapCache();
    const project = put(tmp('proj'), { 'package.json': '{"name":"cart"}', 'cart.js': 'export const total = (xs) => xs.length;\n' });
    let turn = 0;
    const ol = fakeOllama((ms) => {
      turn++;
      const u = last(ms, 'user')?.content ?? '';
      if (turn === 1) return { content: 'The bug is that total counts items instead of adding prices. Change xs.length to a sum.' };
      if (u.includes('no file in the project has changed')) return { calls: [{ name: 'files_edit', args: { path: 'cart.js', find: 'xs.length', replace: 'xs.reduce((s, x) => s + x.price, 0)' } }] };
      return { content: 'Fixed total in cart.js: it now adds the prices.' };
    });
    stops.push(ol.stop);
    const db = openDb(tmp('e2e'));
    kvApply(db, { set: { 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }), 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', agentApproval: 'auto', agentPlanFirst: 'off' }) }, remove: [] });
    const events: Record<string, unknown>[] = [];
    const studio = tmp('e2e-s');
    const svc = new AgentService({ db, studio, broadcast: (e) => events.push(e) });
    const { runId } = svc.start({ model: 'fake', prompt: 'The cart total is wrong, fix it', workId: 'job1', folders: [project], messages: [{ role: 'system', content: 'You are Lotus.' }, { role: 'user', content: 'The cart total is wrong, fix it' }] });
    for (let i = 0; i < 400 && !events.some((e) => e.kind === 'done' || e.kind === 'error'); i++) await Bun.sleep(10);
    expect(events.find((e) => e.kind === 'error')).toBeUndefined();
    expect(events.find((e) => e.kind === 'coding')).toMatchObject({ folder: project });
    expect(readFileSync(join(project, 'cart.js'), 'utf8')).toContain('reduce');
    const first = ol.requests[0];
    const sys = first.messages[0].content;
    expect(sys).toContain("Lotus's coding agent");
    expect(sys).toContain('cart.js');
    expect(sys).not.toContain('artifact.write');
    expect((first.body!.options as { num_predict: number }).num_predict).toBe(CODING_TURN_TOKENS);
    const names = (first.tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(names).toContain('files_edit');
    expect(names).not.toContain('video_make');
    expect(ol.requests[1].messages.some((m) => m.content === NO_CHANGE_NOTE)).toBe(true);
    const run = getRun(db, runId)!;
    expect(run.status).toBe('done');
    expect(run.reply).toBe('Fixed total in cart.js: it now adds the prices.');
    // Nothing landed in Work's own artifacts folder.
    expect(svc.artifacts('job1')).toEqual([]);
    expect(kvGet(db, 'lotus.settings.v1')).toContain('ollama');
  });

  test('Work without a code project keeps its office prompt, tools and 24 steps', async () => {
    __clearCapCache();
    const ol = fakeOllama([{ content: 'Done.' }]);
    stops.push(ol.stop);
    const db = openDb(tmp('office-run'));
    kvApply(db, { set: { 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }), 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama' }) }, remove: [] });
    const events: Record<string, unknown>[] = [];
    const svc = new AgentService({ db, studio: tmp('office-s'), broadcast: (e) => events.push(e) });
    svc.start({ model: 'fake', prompt: 'Write a report', workId: 'job2', messages: [{ role: 'user', content: 'Write a report' }] });
    for (let i = 0; i < 400 && !events.some((e) => e.kind === 'done' || e.kind === 'error'); i++) await Bun.sleep(10);
    expect(events.some((e) => e.kind === 'coding')).toBe(false);
    expect(ol.requests[0].messages[0].content).toContain('artifact.write');
    expect((ol.requests[0].body!.options as { num_predict: number }).num_predict).toBe(4096);
    expect(CODING_MAX_TURNS).toBe(80);
  });
});
