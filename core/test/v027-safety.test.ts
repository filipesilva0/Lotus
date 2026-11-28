// 0.27 safety net: file checkpoints, plan before acting, privacy mode, and backup / restore.

import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openDb } from '../src/db';
import { kvApply, kvGet } from '../src/kv';
import { __clearCapCache } from '../src/agent/llm';
import { AgentService, planFirstFor, PRIVACY_NOTE } from '../src/agent/service';
import { needsPlan, PLAN_FIRST_NOTE } from '../src/agent/loop';
import { Checkpoints } from '../src/checkpoints';
import { guardFetch, PrivacyBlocked } from '../src/privacy';
import { isLocalHost, isLocalUrl, PRIVACY_BLOCKED, privacyFromSettings } from '../../src/lib/netPolicy';
import { backupDue, backupFiles, backupName, createBackup, entryHead, inspectBackup, listBackups, parseTar, pruneBackups, restoreBackup, safeTarget, SECRET_KEYS } from '../src/backup';
import { putMemories, listMemories } from '../src/memory';
import { fakeOllama } from './fakes';

const dirs: string[] = [];
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v027-${tag}-`)); dirs.push(d); return d; };
const stops: (() => void)[] = [];
afterAll(() => { stops.forEach((s) => s()); dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }); });
const until = async (f: () => boolean, n = 500) => { for (let i = 0; i < n && !f(); i++) await Bun.sleep(10); expect(f()).toBe(true); };
type Ev = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('file checkpoints', () => {
  test('keeps the first copy of each file, puts everything back, and that is undoable', () => {
    const data = tmp('cp');
    const work = tmp('cp-files');
    const a = join(work, 'notes.md'), b = join(work, 'new.md');
    writeFileSync(a, 'before');
    const cps = new Checkpoints(data);
    expect(cps.save('run-1', [a, b], { title: 'tidy my notes', source: 'chat' })).toBe(2);
    // A second change to the same file in the same run keeps the first copy.
    writeFileSync(a, 'after one');
    expect(cps.save('run-1', [a])).toBe(0);
    writeFileSync(a, 'after two');
    writeFileSync(b, 'made by the agent');
    const cp = cps.get('run-1')!;
    expect(cp.files.map((f) => [f.existed, !!f.copy])).toEqual([[true, true], [false, false]]);
    const r = cps.restore('run-1');
    expect(r).toMatchObject({ restored: 1, removed: 1, skipped: [] });
    expect(readFileSync(a, 'utf8')).toBe('before');
    expect(existsSync(b)).toBe(false);
    // Undo put back: the state just before restoring comes back.
    cps.restore(r.undoId);
    expect(readFileSync(a, 'utf8')).toBe('after two');
    expect(readFileSync(b, 'utf8')).toBe('made by the agent');
    expect(cps.get('run-1')!.restored).toBeGreaterThan(0);
    expect(cps.get(r.undoId)!.undoes).toBe('run-1');
    expect(cps.list().map((c) => c.id)).toContain('run-1');
  });

  test('old checkpoints are pruned after two weeks', () => {
    let now = Date.now() - 20 * 86_400_000;
    const cps = new Checkpoints(tmp('cp-old'), () => now);
    const f = join(tmp('cp-old-f'), 'x.txt');
    writeFileSync(f, 'x');
    cps.save('old', [f]);
    now = Date.now();
    cps.save('new', [f]);
    expect(cps.get('old')).toBeNull();
    expect(cps.get('new')).not.toBeNull();
  });

  test('an agent run keeps a copy before files.edit and files.write change a file', async () => {
    __clearCapCache();
    const folder = tmp('cp-agent-folder');
    const file = join(folder, 'todo.md');
    writeFileSync(file, '- milk\n- eggs\n');
    const ol = fakeOllama((ms) => {
      const tools = ms.filter((m) => m.role === 'tool').length;
      if (tools === 0) return { calls: [{ name: 'files_edit', args: { path: file, find: '- eggs', replace: '- bread' } }] };
      if (tools === 1) return { calls: [{ name: 'files_write', args: { path: join(folder, 'extra.md'), content: 'new file' } }] };
      return { content: 'Changed todo.md and made extra.md.' };
    });
    stops.push(ol.stop);
    const db = openDb(tmp('cp-agent'));
    kvApply(db, { set: { 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }), 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', agentApproval: 'auto', agentFolders: [folder] }) }, remove: [] });
    const events: Ev[] = [];
    const cps = new Checkpoints(db.dir);
    const svc = new AgentService({ db, studio: tmp('cp-agent-studio'), broadcast: (e) => events.push(e), checkpoints: cps });
    const { runId } = svc.start({ model: 'fake', prompt: 'swap eggs for bread', messages: [{ role: 'system', content: 'You are Lotus.' }, { role: 'user', content: 'swap eggs for bread' }] });
    await until(() => events.some((e) => e.kind === 'done' || e.kind === 'error'));
    expect(events.find((e) => e.kind === 'error')).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe('- milk\n- bread\n');
    const told = events.filter((e) => e.kind === 'checkpoint');
    expect(told.map((e) => e.files)).toEqual([1, 2]);
    expect(told[0].id).toBe(runId);
    cps.restore(runId);
    expect(readFileSync(file, 'utf8')).toBe('- milk\n- eggs\n');
    expect(existsSync(join(folder, 'extra.md'))).toBe(false);
  });
});

describe('plan before acting', () => {
  test('which runs show the plan first', () => {
    expect(planFirstFor('work', { work: true })).toBe(true);
    expect(planFirstFor('work', { work: false })).toBe(false);
    expect(planFirstFor('always', { work: false })).toBe(true);
    expect(planFirstFor('off', { work: true })).toBe(false);
    // Tasks and routines nobody may be watching never wait for a plan.
    expect(planFirstFor('always', { work: true, unattended: true })).toBe(false);
    expect(needsPlan({ name: 'files.read', risk: 'read' })).toBe(false);
    expect(needsPlan({ name: 'files.write', risk: 'risky' })).toBe(true);
    expect(needsPlan({ name: 'agents.deploy', risk: 'read' })).toBe(true);
    expect(needsPlan({ name: 'plan.set', risk: 'read' })).toBe(false);
  });

  const workRun = async (decide: (svc: AgentService, runId: string, step: Ev) => void, planFirst = 'work') => {
    __clearCapCache();
    const ol = fakeOllama((ms) => {
      const tools = ms.filter((m) => m.role === 'tool').map((m) => m.content);
      const lastTool = tools[tools.length - 1] ?? '';
      if (!tools.length) return { calls: [{ name: 'artifact_write', args: { title: 'Plan', filename: 'trip.md', content: '# Trip' } }] };
      if (lastTool.startsWith('(Lotus) The user wants to see your plan')) return { calls: [{ name: 'plan_set', args: { steps: ['Pick cities', 'Write the plan'] } }] };
      if (lastTool.includes('wants changes to the plan')) return { calls: [{ name: 'plan_set', args: { steps: ['Pick 2 cities', 'Write a short plan'] } }] };
      if (lastTool.startsWith('Plan saved')) return { calls: [{ name: 'artifact_write', args: { title: 'Plan', filename: 'trip.md', content: '# Trip' } }] };
      if (lastTool.includes('said no to this plan')) return { content: 'OK, I did nothing.' };
      return { content: 'Done: trip.md.' };
    });
    stops.push(ol.stop);
    const db = openDb(tmp('plan'));
    const studio = tmp('plan-studio');
    kvApply(db, { set: { 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }), 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', agentApproval: 'risky', agentPlanFirst: planFirst }) }, remove: [] });
    const events: Ev[] = [];
    const svc = new AgentService({ db, studio, broadcast: (raw) => { const e = raw as Ev; events.push(e); if (e.kind === 'step' && e.step.status === 'waiting') queueMicrotask(() => decide(svc, e.runId, e.step)); } });
    svc.start({ model: 'fake', prompt: 'plan a trip', workId: 'w1', messages: [{ role: 'system', content: 'You are Lotus.' }, { role: 'user', content: 'plan a trip' }] });
    await until(() => events.some((e) => e.kind === 'done' || e.kind === 'error'));
    return { events, ol, file: join(studio, 'Work', 'w1', 'trip.md') };
  };

  test('nothing is written before the user says yes to the plan', async () => {
    const asked: Ev[] = [];
    const { events, ol, file } = await workRun((svc, runId, step) => { asked.push(step); svc.decide(runId, step.id, true); });
    expect(events.find((e) => e.kind === 'error')).toBeUndefined();
    // The first write was refused with the note, so the model showed its plan.
    expect(ol.requests[1].messages.some((m) => m.content === PLAN_FIRST_NOTE)).toBe(true);
    expect(asked[0].tool).toBe('plan.set');
    expect(asked[0].data).toEqual({ plan: ['Pick cities', 'Write the plan'], planAsk: true });
    expect(asked[0].ask).toContain('Shall I go ahead?');
    expect(ol.requests[0].messages[0].content).toContain('show your plan with plan.set');
    expect(existsSync(file)).toBe(true);
    expect(events.find((e) => e.kind === 'done')!.content).toBe('Done: trip.md.');
  });

  test('changes go back to the model, and no means nothing happens', async () => {
    let n = 0;
    const changed = await workRun((svc, runId, step) => { n++ === 0 ? svc.decide(runId, step.id, false, false, 'only 2 cities') : svc.decide(runId, step.id, true); });
    const plans = changed.events.filter((e) => e.kind === 'step' && e.step.tool === 'plan.set' && e.step.status !== 'running').map((e) => [e.step.status, e.step.detail ?? '']);
    expect(plans).toContainEqual(['denied', 'You asked for changes: only 2 cities']);
    expect(changed.ol.requests.some((r) => r.messages.some((m) => m.content.includes('"only 2 cities"')))).toBe(true);
    expect(existsSync(changed.file)).toBe(true);

    const refused = await workRun((svc, runId, step) => svc.decide(runId, step.id, false));
    expect(existsSync(refused.file)).toBe(false);
    expect(refused.events.find((e) => e.kind === 'done')!.content).toBe('OK, I did nothing.');
  });

  test('"Go ahead without asking" lets the rest of the job run without permission requests', async () => {
    const asked: string[] = [];
    // Ask every step: after the plan, artifact.write would normally ask too.
    const { file } = await workRun((svc, runId, step) => { asked.push(step.tool); svc.decide(runId, step.id, true, step.tool === 'plan.set'); });
    expect(existsSync(file)).toBe(true);
    expect(asked).toEqual(['plan.set']);
  });

  test('off: Work runs as before', async () => {
    const asked: string[] = [];
    const { file } = await workRun((svc, runId, step) => { asked.push(step.tool); svc.decide(runId, step.id, true); }, 'off');
    expect(existsSync(file)).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe('privacy mode', () => {
  test('only this computer and the home network count as local', () => {
    for (const h of ['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.20', '172.20.0.1', '169.254.1.1', '::1', '[::1]', 'fd00::1', 'nas', 'desktop-pc.local', '100.100.1.1']) expect(isLocalHost(h)).toBe(true);
    for (const h of ['api.openai.com', 'huggingface.co', '8.8.8.8', '172.32.0.1', '192.169.0.1', 'github.com', '2001:4860::8888']) expect(isLocalHost(h)).toBe(false);
    expect(isLocalUrl('http://127.0.0.1:11434/api/chat')).toBe(true);
    expect(isLocalUrl('https://tauri.localhost/index.html')).toBe(true);
    expect(isLocalUrl('/assets/x.js')).toBe(true);
    expect(isLocalUrl('https://duckduckgo.com/html?q=x')).toBe(false);
    expect(privacyFromSettings('{"privacyMode":true}')).toBe(true);
    expect(privacyFromSettings('{"privacyMode":"yes"}')).toBe(false);
    expect(privacyFromSettings(null)).toBe(false);
  });

  test('the guarded fetch refuses the internet only while the switch is on', async () => {
    let on = true;
    const calls: string[] = [];
    const f = guardFetch(() => on, (async (u: string) => { calls.push(String(u)); return new Response('ok'); }) as unknown as typeof fetch);
    await expect(f('https://api.openai.com/v1/chat/completions')).rejects.toBeInstanceOf(PrivacyBlocked);
    await expect(f('https://huggingface.co/x')).rejects.toThrow(PRIVACY_BLOCKED);
    expect(await (await f('http://127.0.0.1:8080/health')).text()).toBe('ok');
    on = false;
    await f('https://huggingface.co/x');
    expect(calls).toEqual(['http://127.0.0.1:8080/health', 'https://huggingface.co/x']);
  });

  test('runs get no web or browser tools and are told why', async () => {
    __clearCapCache();
    const ol = fakeOllama(() => ({ content: 'Privacy mode is on.' }));
    stops.push(ol.stop);
    const db = openDb(tmp('priv'));
    kvApply(db, { set: { 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }), 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', privacyMode: true, browserUse: true }) }, remove: [] });
    const events: Ev[] = [];
    const svc = new AgentService({ db, studio: tmp('priv-s'), broadcast: (e) => events.push(e) });
    const names = svc.toolsFor({ web: true, workId: 'w' }).map((t) => t.name);
    expect(names.some((n) => n.startsWith('web.') || n.startsWith('browser.'))).toBe(false);
    expect(names).toContain('files.read');
    svc.start({ model: 'fake', prompt: 'news today', web: true, messages: [{ role: 'system', content: 'You are Lotus.' }, { role: 'user', content: 'news today' }] });
    await until(() => events.some((e) => e.kind === 'done' || e.kind === 'error'));
    expect(ol.requests[0].messages[0].content).toContain(PRIVACY_NOTE.trim());
    kvApply(db, { set: { 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama' }) }, remove: [] });
    expect(svc.toolsFor({ web: true }).map((t) => t.name)).toContain('web.search');
  });
});

describe('backup and restore', () => {
  test('tar entries round-trip, long names and odd sizes included', async () => {
    const long = `Studio/Images/${'a very long folder name '.repeat(6)}/picture é.png`;
    const files: [string, Buffer][] = [['lotus-backup.json', Buffer.from('{"x":1}')], [long, Buffer.alloc(1300, 7)], ['Studio/empty.txt', Buffer.alloc(0)]];
    const parts: Buffer[] = [];
    for (const [n, b] of files) { parts.push(entryHead(n, b.length, '0', Date.now()), b, Buffer.alloc((512 - (b.length % 512)) % 512)); }
    parts.push(Buffer.alloc(1024));
    const whole = Buffer.concat(parts);
    // Fed in awkward chunk sizes, as a gzip stream would.
    async function* chunks() { for (let i = 0; i < whole.length; i += 333) yield whole.subarray(i, i + 333); }
    const got: [string, Buffer][] = [];
    await parseTar(chunks(), (e) => { const bufs: Buffer[] = []; return { write: (b) => { bufs.push(Buffer.from(b)); }, end: () => { got.push([e.path, Buffer.concat(bufs)]); } }; });
    expect(got.map(([n, b]) => [n, b.length])).toEqual(files.map(([n, b]) => [n, b.length]));
    expect(got[1][1].equals(files[1][1])).toBe(true);
  });

  test('paths inside a backup can never land outside the folder', () => {
    const root = tmp('safe');
    expect(safeTarget(root, '../../etc/passwd')).toBeNull();
    expect(safeTarget(root, 'C:/Windows/x')).toBeNull();
    expect(safeTarget(root, 'Images/a.png')).toBe(join(root, 'Images', 'a.png'));
  });

  const setup = () => {
    const studio = tmp('bk-studio');
    const data = join(studio, 'Data');
    const db = openDb(data);
    mkdirSync(join(studio, 'Images', 'cats'), { recursive: true });
    writeFileSync(join(studio, 'Images', 'cats', 'one.png'), 'png-bytes');
    mkdirSync(join(studio, 'Models', 'chat'), { recursive: true });
    writeFileSync(join(studio, 'Models', 'chat', 'big.gguf'), Buffer.alloc(4096, 1));
    mkdirSync(join(studio, 'Engines', 'llama'), { recursive: true });
    writeFileSync(join(studio, 'Engines', 'llama', 'llama-server.exe'), 'exe');
    mkdirSync(join(studio, 'Work', '.browser'), { recursive: true });
    writeFileSync(join(studio, 'Work', '.browser', 'cache'), 'tmp');
    writeFileSync(join(data, 'licence.json'), '{"key":"secret"}');
    mkdirSync(join(data, 'skills'), { recursive: true });
    writeFileSync(join(data, 'skills', 'my-skill.md'), 'skill');
    kvApply(db, { set: {
      'lotus.sessions.v1': JSON.stringify([{ id: 'c1', title: 'Trip' }, { id: 'c2', title: 'Budget' }]),
      'lotus.settings.v1': JSON.stringify({ appearance: 'dark', lotusFolderPath: studio }),
      'lotus.engineAuth.v1': JSON.stringify({ llamacpp: 'sk-secret' }),
      'lotus.setup.v1': '{"done":true}',
    }, remove: [] });
    putMemories(db, [{ id: 'm1', kind: 'memory', text: 'Likes plain words', source: 'user', uses: 0, ts: 1, updated: 1 }] as never);
    return { studio, data, db };
  };

  test('a backup holds chats, memory, images and skills; not models (unless asked), engines, temp files, the licence or keys', async () => {
    const { studio, db } = setup();
    const est = backupFiles({ studio, dataDir: db.dir });
    const names = est.files.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(['Studio/Images/cats/one.png', 'Data/skills/my-skill.md']));
    expect(names.some((n) => /Models|Engines|\.browser|licence|lotus\.db/.test(n))).toBe(false);
    expect(est.modelsBytes).toBe(4096);
    expect(backupFiles({ studio, dataDir: db.dir }, { models: true }).files.map((f) => f.name)).toContain('Studio/Models/chat/big.gguf');

    const r = await createBackup({ db, studio, version: 'test', now: new Date(2026, 10, 28, 17, 52).getTime() });
    expect(r.path).toBe(join(studio, 'Backups', 'Lotus backup 2026-11-28 17-52.lotusbackup'));
    expect(r.manifest.counts).toMatchObject({ chats: 2, memories: 1 });
    expect(r.manifest.includes).toEqual({ models: false, keys: false });
    const m = await inspectBackup(r.path);
    expect(m.counts.chats).toBe(2);
    expect(listBackups(join(studio, 'Backups')).map((b) => b.kind)).toEqual(['manual']);
    // A backup made into the Backups folder doesn't include older backups.
    expect(backupFiles({ studio, dataDir: db.dir }).files.some((f) => f.name.endsWith('.lotusbackup'))).toBe(false);
  });

  test('restore brings everything back, keeps this PC’s keys and folder, and makes a "before restore" backup first', async () => {
    const { studio, db } = setup();
    const { path } = await createBackup({ db, studio, version: 'test' });
    // Things change after the backup…
    kvApply(db, { set: { 'lotus.sessions.v1': JSON.stringify([{ id: 'c9', title: 'Something new' }]), 'lotus.settings.v1': JSON.stringify({ appearance: 'light', lotusFolderPath: '/new/place' }), 'lotus.engineAuth.v1': JSON.stringify({ llamacpp: 'sk-new' }) }, remove: [] });
    rmSync(join(studio, 'Images', 'cats', 'one.png'));
    putMemories(db, [{ id: 'm2', kind: 'memory', text: 'Something else', source: 'auto', uses: 0, ts: 2, updated: 2 }] as never);

    const r = await restoreBackup({ db, studio, version: 'test', file: path });
    expect(JSON.parse(kvGet(db, 'lotus.sessions.v1')!)).toEqual([{ id: 'c1', title: 'Trip' }, { id: 'c2', title: 'Budget' }]);
    const settings = JSON.parse(kvGet(db, 'lotus.settings.v1')!);
    expect(settings.appearance).toBe('dark');
    expect(settings.lotusFolderPath).toBe('/new/place');
    // The backup had no keys, so this PC's stay.
    expect(kvGet(db, 'lotus.engineAuth.v1')).toBe(JSON.stringify({ llamacpp: 'sk-new' }));
    expect(listMemories(db).map((x) => x.id)).toEqual(['m1']);
    expect(readFileSync(join(studio, 'Images', 'cats', 'one.png'), 'utf8')).toBe('png-bytes');
    expect(r.safety && existsSync(r.safety)).toBe(true);
    expect(r.safety).toContain('(before restore)');
    // The before-restore backup has the keys (it is your own undo), and restoring it undoes the restore.
    expect((await inspectBackup(r.safety!)).includes.keys).toBe(true);
    await restoreBackup({ db, studio, version: 'test', file: r.safety! });
    expect(JSON.parse(kvGet(db, 'lotus.sessions.v1')!)).toEqual([{ id: 'c9', title: 'Something new' }]);
  });

  test('a file that is not a backup, or one from a newer Lotus, is refused before anything changes', async () => {
    const d = tmp('bad');
    const junk = join(d, 'junk.lotusbackup');
    writeFileSync(junk, 'not a backup at all');
    await expect(inspectBackup(junk)).rejects.toThrow(/isn’t a Lotus backup|damaged/);
    const other = join(d, 'other.lotusbackup');
    const body = Buffer.from('hello');
    writeFileSync(other, gzipSync(Buffer.concat([entryHead('readme.txt', body.length, '0', 0), body, Buffer.alloc(507), Buffer.alloc(1024)])));
    await expect(inspectBackup(other)).rejects.toThrow(/isn’t a Lotus backup/);
    const newer = join(d, 'newer.lotusbackup');
    const man = Buffer.from(JSON.stringify({ format: 1, app: 'Lotus', schema: 999, created: 0, kind: 'manual', includes: { models: false, keys: false }, counts: {}, bytes: 0 }));
    writeFileSync(newer, gzipSync(Buffer.concat([entryHead('lotus-backup.json', man.length, '0', 0), man, Buffer.alloc((512 - (man.length % 512)) % 512), Buffer.alloc(1024)])));
    await expect(inspectBackup(newer)).rejects.toThrow(/newer Lotus/);
  });

  test('automatic backups: when they are due, their names, and only the newest few are kept', () => {
    const now = Date.now();
    expect(backupDue({ auto: 'weekly' }, now)).toBe(true);
    expect(backupDue({ auto: 'weekly', last: now - 2 * 86_400_000 }, now)).toBe(false);
    expect(backupDue({ auto: 'daily', last: now - 86_400_000 }, now)).toBe(true);
    expect(backupDue({ auto: 'off' }, now)).toBe(false);
    const d = tmp('prune');
    for (let i = 0; i < 5; i++) { const f = join(d, backupName(now - i * 86_400_000, 'automatic').replace('.lotusbackup', ` ${i}.lotusbackup`)); writeFileSync(f, 'x'); }
    writeFileSync(join(d, backupName(now - 9e8, 'manual')), 'mine');
    pruneBackups(d, 3);
    const left = listBackups(d);
    expect(left.filter((b) => b.kind === 'automatic').length).toBe(3);
    expect(left.filter((b) => b.kind === 'manual').length).toBe(1);
    expect(SECRET_KEYS).toContain('lotus.engineAuth.v1');
    expect(statSync(d).isDirectory()).toBe(true);
  });
});
