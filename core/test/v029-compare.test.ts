// 0.29.0 Compare and combine: who answers, the order answers run in on every kind of computer, keeping
// an answer (the others stay as versions), the combine request, side-by-side chats, and two built-in
// models at once when the graphics card has room.

import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  answerCtx, cleanCompare, combineRequest, howItRuns, keepAnswer, laneHistory, laneRows, pairCandidate, resolvePick, resolvePicks,
  runPlan, settleCompare, stopCompare, thinkFor, type CompareAnswer, type CompareTarget, type ResolveCtx,
} from '../../src/chat/compare';
import type { ModelPreset } from '../../src/chat/presets';
import type { ChatMessage } from '../../src/types/lotus';
import { Builtins } from '../src/engines/manager';

const dirs: string[] = [];
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v029-${tag}-`)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } } });

const preset = (id: string, p: Partial<ModelPreset> = {}): ModelPreset => ({ id, name: id, model: `${id}-model`, backend: 'builtin', temperature: 0.4, thinkLevel: 'low', context: 'auto', personalityId: '', ...p });
const ctx = (p: Partial<ResolveCtx> = {}): ResolveCtx => ({
  presets: [preset('coder'), preset('writer', { backend: 'llamacpp', url: 'https://api.openai.com', model: 'gpt-x', thinkLevel: 'max', temperature: 9 }), preset('olla', { backend: 'ollama', model: 'qwen3:8b' })],
  selectedModel: 'llama-8b', llmBackend: 'builtin', llamacppUrl: 'http://127.0.0.1:8080', temperature: 0.7, think: 'off', personalityId: 'pirate',
  ollamaUrl: 'http://127.0.0.1:11434', serviceName: (u) => (u.includes('api.openai.com') ? 'OpenAI' : undefined), ...p,
});
const target = (key: string, p: Partial<CompareTarget> = {}): CompareTarget => ({ key, label: key, model: key, backend: 'builtin', temperature: 0.7, think: 'off', personalityId: '', remote: false, where: 'On this PC', ...p });

describe('who answers', () => {
  test('what is chosen now, a preset, or another model', () => {
    expect(resolvePick('current', ctx())).toMatchObject({ model: 'llama-8b', backend: 'builtin', remote: false, where: 'On this PC', personalityId: 'pirate', temperature: 0.7 });
    expect(resolvePick('model:gemma-4b', ctx())).toMatchObject({ model: 'gemma-4b', backend: 'builtin', remote: false });
    expect(resolvePick('preset:coder', ctx())).toMatchObject({ label: 'coder', model: 'coder-model', think: 'low', temperature: 0.4, personalityId: 'pirate' });
    // A cloud preset leaves the PC and says where to; a silly temperature from disk is kept in range.
    expect(resolvePick('preset:writer', ctx())).toMatchObject({ remote: true, where: 'Cloud: OpenAI', url: 'https://api.openai.com', temperature: 2, think: 'max' });
    expect(resolvePick('preset:olla', ctx())).toMatchObject({ remote: false, backend: 'ollama' });
    expect(resolvePick('preset:olla', ctx({ ollamaUrl: 'http://192.0.2.5:11434' }))).toMatchObject({ remote: true, where: 'Ollama on another computer' });
    // Chat on a cloud service: "chosen now" is that cloud model.
    expect(resolvePick('current', ctx({ llmBackend: 'llamacpp', llamacppUrl: 'https://api.groq.com/openai', selectedModel: 'llama-70b' }))).toMatchObject({ remote: true, where: 'Cloud: api.groq.com' });
  });
  test('deleted presets, repeats and more than three are left out', () => {
    expect(resolvePick('preset:gone', ctx())).toBeNull();
    expect(resolvePick('current', ctx({ selectedModel: '' }))).toBeNull();
    expect(resolvePick('nonsense', ctx())).toBeNull();
    expect(resolvePicks(['current', 'current', 'preset:gone', 'preset:coder', 'preset:writer', 'preset:olla'], ctx()).map((t) => t.key)).toEqual(['current', 'preset:coder', 'preset:writer']);
  });
  test('saved choices from disk are cleaned', () => {
    expect(cleanCompare(undefined)).toEqual({ picks: [], combine: false, combiner: 'current', blind: false });
    expect(cleanCompare({ picks: ['current', 'current', 'x', 'preset:a', 'model:b', 'preset:c'], combine: true, combiner: 'preset:a' })).toEqual({ picks: ['current', 'preset:a', 'model:b'], combine: true, combiner: 'preset:a', blind: false });
    expect(cleanCompare({ picks: 'no', combine: 'yes', combiner: 3 })).toEqual({ picks: [], combine: false, combiner: 'current', blind: false });
  });
  test('Max thinking is High for a single answer; Off is off', () => {
    expect(thinkFor('off')).toBe(false);
    expect(thinkFor('low')).toBe('low');
    expect(thinkFor('max')).toBe('high');
  });
});

describe('the order answers run in, on every computer', () => {
  const a = target('a'), b = target('b'), cloud = target('c', { remote: true, backend: 'llamacpp', where: 'Cloud: OpenAI' }), cloud2 = target('d', { remote: true, backend: 'llamacpp' });
  test('cloud answers start at once; this PC runs one model at a time', () => {
    expect(runPlan([a, cloud, b])).toEqual({ now: [1], queue: [0, 2] });
    expect(runPlan([cloud, cloud2])).toEqual({ now: [0, 1], queue: [] });
    expect(howItRuns([cloud, cloud2])).toContain('same time');
    expect(howItRuns([a, b])).toContain('one after another');
    expect(howItRuns([a, b, target('e')])).toContain('3 times as long');
    expect(howItRuns([a, cloud])).toContain('cloud answers arrive at once');
  });
  test('two different built-in models may run together when they fit (the core decides)', () => {
    expect(pairCandidate([a, b])).toEqual([0, 1]);
    expect(pairCandidate([cloud, a, b])).toEqual([1, 2]);
    // The same model twice (two presets of one model) can't: one engine, one model.
    expect(pairCandidate([a, target('a2', { model: 'a' })])).toBeNull();
    expect(pairCandidate([a, target('o', { backend: 'ollama' })])).toBeNull();
    expect(runPlan([a, b, target('e')], [0, 1])).toEqual({ now: [0, 1], queue: [2] });
    expect(howItRuns([a, b], [0, 1])).toContain('room for both');
  });
  test('the context fits the conversation, in 4K steps, between 8K and 32K', () => {
    expect(answerCtx(100)).toBe(8192);
    expect(answerCtx(40_000)).toBe(16384);
    expect(answerCtx(10_000_000)).toBe(32768);
  });
});

const answer = (label: string, content: string, status: CompareAnswer['status'] = 'done'): CompareAnswer => ({ key: label, label, where: 'On this PC', model: label, remote: false, content, status });
const base = (): ChatMessage[] => [
  { id: 'u1', role: 'user', content: 'hi', timestamp: '' },
  { id: 'a1', role: 'assistant', content: 'hello', timestamp: '' },
  { id: 'u2', role: 'user', content: 'Explain tides', timestamp: '' },
  { id: 'a2', role: 'assistant', content: '', timestamp: '', compare: { answers: [answer('A', 'Moon pulls.'), answer('B', 'Gravity of moon and sun.'), answer('C', '', 'error')] } },
];

describe('keeping an answer', () => {
  test('the kept answer becomes the reply; the others stay as its other versions', () => {
    const out = keepAnswer(base(), 'a2', 1);
    expect(out).toHaveLength(4);
    expect(out[3]).toMatchObject({ role: 'assistant', content: 'Gravity of moon and sun.', from: 'B · On this PC' });
    expect(out[3].compare).toBeUndefined();
    const b = out[2].branch!;
    expect(b.list).toHaveLength(2); // the failed answer isn't kept
    expect(b.index).toBe(1);
    expect(b.list[0][1].content).toBe('Moon pulls.');
    expect(out[2].content).toBe('Explain tides');
  });
  test('a combined reply is one of the versions', () => {
    const m = base();
    m[3] = { ...m[3], content: 'Tides come from the moon and the sun.', compare: { ...m[3].compare!, combine: { label: 'A', where: 'On this PC', status: 'done' } } };
    const out = keepAnswer(m, 'a2', 'combined');
    expect(out[3].content).toBe('Tides come from the moon and the sun.');
    expect(out[3].from).toContain('Combined by A from 2 answers');
    expect(out[2].branch!.list).toHaveLength(3);
  });
  test('only the last reply, and an earlier edit keeps its versions', () => {
    const m = base();
    expect(keepAnswer(m, 'a1', 0)).toBe(m);
    m[2] = { ...m[2], branch: { list: [[{ id: 'old', role: 'user', content: 'Old question', timestamp: '' }, { id: 'oa', role: 'assistant', content: 'old answer', timestamp: '' }], []], index: 1 } };
    const out = keepAnswer(m, 'a2', 0);
    expect(out[2].branch!.list.map((t) => t[1]?.content)).toEqual(['old answer', 'Gravity of moon and sun.', 'Moon pulls.']);
    expect(out[3].content).toBe('Moon pulls.');
  });
  test('writing on without picking keeps the combined reply, else the first answer', () => {
    expect(settleCompare(base())[3].content).toBe('Moon pulls.');
    const running = base(); running[3] = { ...running[3], isStreaming: true };
    expect(settleCompare(running)).toBe(running);
    expect(settleCompare(base().slice(0, 2))).toHaveLength(2);
  });
  test('after a restart nothing shows as running', () => {
    const m: ChatMessage = { id: 'x', role: 'assistant', content: '', timestamp: '', compare: { answers: [answer('A', 'x', 'writing'), answer('B', '', 'waiting'), answer('C', 'y')], combine: { label: 'A', where: '', status: 'waiting' } } };
    const s = stopCompare(m).compare!;
    expect(s.answers.map((a) => a.status)).toEqual(['stopped', 'stopped', 'done']);
    expect(s.combine!.status).toBe('stopped');
  });
});

describe('combining answers', () => {
  test('answers are numbered, not named, and the reply speaks as one voice', () => {
    const r = combineRequest('Explain tides', ['Moon pulls.', 'Gravity of moon and sun.']);
    expect(r.startsWith('Explain tides')).toBe(true);
    expect(r).toContain('### Answer 1\nMoon pulls.');
    expect(r).toContain('### Answer 2\nGravity of moon and sun.');
    expect(r).toContain('do not mention the answers');
    expect(r).not.toContain('A ·');
  });
});

describe('two chats side by side', () => {
  const ms: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'hi', timestamp: '' },
    { id: 'l1', role: 'assistant', content: 'left hi', timestamp: '', lane: 0 },
    { id: 'r1', role: 'assistant', content: 'right hi', timestamp: '', lane: 1 },
    { id: 'u2', role: 'user', content: 'more', timestamp: '' },
    { id: 'r2', role: 'assistant', content: 'right more', timestamp: '', lane: 1 },
  ];
  test('each side sees only its own replies', () => {
    expect(laneHistory(ms, 0).map((m) => m.id)).toEqual(['u1', 'l1', 'u2']);
    expect(laneHistory(ms, 1).map((m) => m.id)).toEqual(['u1', 'r1', 'u2', 'r2']);
  });
  test('rows pair each message with its two replies', () => {
    const rows = laneRows(ms);
    expect(rows.map((r) => [r.user.id, r.replies[0]?.id, r.replies[1]?.id])).toEqual([['u1', 'l1', 'r1'], ['u2', undefined, 'r2']]);
  });
});

// ── Two built-in models at once (a stand-in llama-server) ──────────────────────────────────────────

const FAKES = resolve(import.meta.dir, 'fake-engines');

describe.skipIf(process.platform === 'win32')('two built-in models at once', () => {
  function setup(gpu: { usedMb: number; totalMb: number } | null) {
    const studio = tmp('studio');
    const argsLog = join(studio, 'args.log');
    const bin = join(studio, 'Engines', 'llama.cpp', 'b200');
    mkdirSync(bin, { recursive: true });
    const exe = join(bin, 'llama-server');
    writeFileSync(exe, `#!/bin/sh\necho "$@" >> "${argsLog}"\nexec "${process.execPath}" "${join(FAKES, 'fake-llama.ts')}" "$@"\n`);
    chmodSync(exe, 0o755);
    writeFileSync(join(studio, 'Engines', 'builtin.json'), JSON.stringify({ llama: { tag: 'b200', flavour: 'cpu', dir: bin, exes: { 'llama-server': exe }, installedAt: 1 } }));
    mkdirSync(join(studio, 'Models', 'chat'), { recursive: true });
    // Tiny stand-in files: no GGUF header, so memory is estimated from the file size (about 1 GB each).
    writeFileSync(join(studio, 'Models', 'chat', 'a.gguf'), Buffer.alloc(1024 * 1024 * 1024 / 64));
    writeFileSync(join(studio, 'Models', 'chat', 'b.gguf'), Buffer.alloc(1024 * 1024 * 1024 / 64));
    const rec = (id: string) => ({ id, kind: 'chat', title: id.toUpperCase(), files: [`chat/${id}.gguf`], gguf: `chat/${id}.gguf`, bytes: 1, at: 1 });
    writeFileSync(join(studio, 'Models', 'models.json'), JSON.stringify({ version: 1, installed: { a: rec('a'), b: rec('b') } }));
    const kv: Record<string, string> = { 'lotus.settings.v1': JSON.stringify({ vramReserveMb: 1024 }) };
    const b = new Builtins({ studio, broadcast: () => undefined, kvGet: (k: string) => kv[k] ?? null, kvSet: (k: string, v: string) => { kv[k] = v; }, gpuMemory: async () => (gpu ? { ...gpu } : null), machine: async () => ({ unified: false, ramGb: 16, vramGb: 0 }) } as never);
    const launches = () => { try { return readFileSync(argsLog, 'utf8').split('\n').filter((l) => l.includes('--port')).map((l) => ({ model: /chat\/(\w)\.gguf/.exec(l)?.[1], ctx: Number(/-c (\d+)/.exec(l)?.[1]) })); } catch { return []; } };
    return { b, launches };
  }

  test('a big card starts a second engine; both answer, then it stops', async () => {
    const t = setup({ usedMb: 1000, totalMb: 24000 });
    expect(await t.b.pairFit('a', 'b', 8192)).toMatchObject({ fits: true });
    const r = await t.b.ensurePair('a', 'b', 8192);
    expect(r.urls).toHaveLength(2);
    expect(r.urls![0]).not.toBe(r.urls![1]);
    for (const u of r.urls!) expect((await fetch(`${u}/health`)).ok).toBe(true);
    expect(t.launches().map((l) => l.model)).toEqual(['a', 'b']);
    expect(t.b.sideStatus()).toMatchObject({ model: 'b', ctx: 8192 });
    // While both run, an Auto chat request leaves the main one alone…
    expect(await t.b.ensureChat('a', { auto: true })).toBe(r.urls![0]);
    t.b.stopSide();
    expect(t.b.sideStatus()).toBeNull();
    // …afterwards Auto sizes it again for everyday chat.
    await t.b.ensureChat('a', { auto: true });
    expect(t.launches()).toHaveLength(3);
    expect(t.launches()[2].ctx).toBeGreaterThan(8192);
    t.b.stopChat();
  }, 30_000);

  test('a small card, no graphics card, or the same model twice: one after another', async () => {
    const small = setup({ usedMb: 6500, totalMb: 8188 });
    expect(await small.b.pairFit('a', 'b', 8192)).toMatchObject({ fits: false, reason: 'too-big' });
    expect(await small.b.ensurePair('a', 'b', 8192)).toEqual({ urls: null, reason: 'too-big' });
    expect(small.launches()).toHaveLength(0);
    const cpu = setup(null);
    expect(await cpu.b.pairFit('a', 'b', 8192)).toMatchObject({ fits: false, reason: 'no-gpu' });
    expect(await cpu.b.pairFit('a', 'a', 8192)).toMatchObject({ fits: false, reason: 'same' });
  });
});
