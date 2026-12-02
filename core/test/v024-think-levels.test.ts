// 0.24: the on/off Think button became a thinking level (Off, Low, Medium, High, Max). Each level is a
// plan (core/src/agent/think.ts): how long the thinking turn before acting may be, and how many times the
// answer is checked. Tool turns never reason at any level. `true` from an older build means High.

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db';
import { kvApply, kvGet } from '../src/kv';
import { DEFAULT_DENY, parseRules } from '../src/agent/policy';
import { Registry } from '../src/agent/registry';
import { runAgent, type AgentDeps } from '../src/agent/loop';
import { __clearCapCache, type WireMsg } from '../src/agent/llm';
import { thinkLevel, thinkPlan, type ThinkLevel } from '../src/agent/think';
import { ALL_TOOLS } from '../src/agent/service';
import type { AgentEvent } from '../src/agent/types';
import { fakeOllama, last } from './fakes';
import { THINK_LEVELS, passesFor, thinkFromCommand, thinkLevelOf } from '../../src/chat/thinkLevel';

const dirs: string[] = [];
const stops: (() => void)[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-lvl-${p}-`)); dirs.push(d); return d; };
afterAll(() => { stops.forEach((s) => s()); dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }); });

function harness(url: string, model = 'fake') {
  const db = openDb(tmp('db'));
  const studio = tmp('studio');
  const events: AgentEvent[] = [];
  const deps: AgentDeps = {
    llm: { backend: 'ollama', url, fetch },
    registry: new Registry(ALL_TOOLS),
    ctx: { db, studio, folders: [studio], memoryOn: true, fetch, kvSet: (k, v) => { kvApply(db, { set: { [k]: v }, remove: [] }); }, kvGet: (k) => kvGet(db, k) },
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    record: () => undefined,
    approve: async () => true,
  };
  const req = (text: string, think: boolean | ThinkLevel) => ({
    runId: 'r1', model, think, messages: [{ role: 'system', content: 'You are Lotus.' }, { role: 'user', content: text }] as WireMsg[],
    tools: ALL_TOOLS.filter((t) => !t.name.startsWith('web.') && !t.name.startsWith('computer.') && !t.name.startsWith('browser.')), approval: 'auto' as const, rules: parseRules(DEFAULT_DENY),
  });
  return { events, deps, req };
}

const isReview = (ms: WireMsg[], body: { tools?: unknown[] }) => !body.tools?.length && String(last(ms, 'user')?.content ?? '').includes('strict expert reviewer');
const isAnalysis = (ms: WireMsg[], body: { tools?: unknown[] }) => !body.tools?.length && String(last(ms, 'user')?.content ?? '').includes('analyse the user');

/** Runs one question at a level against a fake engine whose review always finds a problem. */
async function run(level: boolean | ThinkLevel, model = 'fake', caps = ['completion', 'tools']) {
  __clearCapCache();
  const seen = { analysis: [] as number[], reviews: 0, toolTurnThink: [] as unknown[], asideThink: [] as unknown[], toolTurnTokens: [] as number[], lastUser: [] as string[] };
  const ol = fakeOllama((ms, body) => {
    const b = body as { tools?: unknown[]; think?: unknown; options?: { num_predict?: number } };
    if (isAnalysis(ms, b)) { seen.analysis.push(b.options?.num_predict ?? 0); seen.asideThink.push(b.think); return { content: 'A plan.' }; }
    if (isReview(ms, b)) { seen.reviews++; seen.asideThink.push(b.think); return { content: 'Say which city.' }; }
    seen.toolTurnThink.push(b.think);
    seen.toolTurnTokens.push(b.options?.num_predict ?? 0);
    seen.lastUser.push(String(last(ms, 'user')?.content ?? ''));
    return { content: 'Paris is the capital of France.' };
  }, { capabilities: caps });
  stops.push(ol.stop);
  const h = harness(ol.url, model);
  const out = await runAgent(h.req('capital of france?', level), h.deps);
  return { seen, out };
}

describe('thinking levels', () => {
  test('each level is a plan; older builds sent true for High', () => {
    expect(thinkLevel(true)).toBe('high');
    expect(thinkLevel(false)).toBe('off');
    expect(thinkLevel(undefined)).toBe('off');
    expect(thinkLevel('nonsense')).toBe('off');
    expect(thinkPlan('off')).toEqual({ analyse: 0, reviews: 0 });
    expect(thinkPlan('low').reviews).toBe(0);
    expect(thinkPlan('medium').analyse).toBeGreaterThan(thinkPlan('low').analyse);
    expect(thinkPlan(true)).toEqual(thinkPlan('high'));
    expect(thinkPlan('high').reviews).toBe(1);
    expect(thinkPlan('max').reviews).toBe(2);
    expect(thinkPlan('max').analyse).toBeGreaterThan(thinkPlan('high').analyse);
  });

  test('Off: no thinking turn, no review', async () => {
    const { seen, out } = await run('off');
    expect(seen.analysis).toEqual([]);
    expect(seen.reviews).toBe(0);
    expect(out.content).toBe('Paris is the capital of France.');
  });

  test('a model that can\'t think: Low and Medium think first (Low shorter) and do not check the answer', async () => {
    const low = await run('low');
    const med = await run('medium');
    expect(low.seen.analysis.length).toBe(1);
    expect(med.seen.analysis.length).toBe(1);
    expect(low.seen.analysis[0]).toBeLessThan(med.seen.analysis[0]);
    expect(low.seen.reviews + med.seen.reviews).toBe(0);
  });

  test('a model that can\'t think: High checks the answer once (like Think on before), Max up to twice', async () => {
    const high = await run('high');
    const legacy = await run(true);
    const max = await run('max');
    expect(high.seen.reviews).toBe(1);
    expect(legacy.seen.reviews).toBe(1);
    expect(max.seen.reviews).toBe(2);
    expect(max.seen.analysis[0]).toBeGreaterThan(high.seen.analysis[0]);
  });

  test('a model that can\'t think: no turn asks it to reason', async () => {
    for (const l of ['low', 'high', 'max'] as const) {
      const { seen } = await run(l);
      expect(seen.toolTurnThink.every((t) => t === false || t === undefined)).toBe(true);
    }
  });

  // 0.36 (critique #3): a model that thinks by itself uses its own thinking at the level, with no extra rounds.
  test('a thinking model: no analysis round, every turn thinks, more room per turn; Max checks once', async () => {
    const T = ['completion', 'tools', 'thinking'];
    for (const l of ['low', 'medium', 'high'] as const) {
      const { seen, out } = await run(l, 'fake', T);
      expect(seen.analysis).toEqual([]);
      expect(seen.reviews).toBe(0);
      expect(seen.toolTurnThink.every((t) => t === true)).toBe(true);
      expect(seen.toolTurnTokens[0]).toBeGreaterThan(4096);
      expect(out.content).toBe('Paris is the capital of France.');
    }
    const low = await run('low', 'fake', T);
    expect(low.seen.lastUser[0]).toContain('Think briefly');
    const max = await run('max', 'fake', T);
    expect(max.seen.analysis).toEqual([]);
    expect(max.seen.reviews).toBe(1);
    const off = await run('off', 'fake', T);
    expect(off.seen.toolTurnThink.every((t) => t === false)).toBe(true);
    expect(thinkPlan('medium', true)).toMatchObject({ analyse: 0, reviews: 0, native: true });
  });

  test('gpt-oss on Ollama gets the level as its reasoning effort', async () => {
    const T = ['completion', 'tools', 'thinking'];
    const low = await run('low', 'gpt-oss:20b', T);
    expect(low.seen.toolTurnThink.every((t) => t === 'low')).toBe(true);
    const max = await run('max', 'gpt-oss:20b', T);
    expect([...max.seen.toolTurnThink, ...max.seen.asideThink].every((t) => t === 'high')).toBe(true);
  });
});

describe('the app side', () => {
  test('a chat saved before 0.24 keeps its setting: Think on is High', () => {
    expect(thinkLevelOf({ thinking: true })).toBe('high');
    expect(thinkLevelOf({ think: true })).toBe('high');
    expect(thinkLevelOf({})).toBe('off');
    expect(thinkLevelOf({ thinking: true, thinkLevel: 'low' })).toBe('low');
    expect(thinkLevelOf({ thinkLevel: 'bogus' })).toBe('off');
  });

  test('/think: alone toggles, a word picks a level', () => {
    expect(thinkFromCommand('', 'off')).toBe('high');
    expect(thinkFromCommand('', 'low')).toBe('off');
    expect(thinkFromCommand('max', 'off')).toBe('max');
    expect(thinkFromCommand('xhigh', 'off')).toBe('max');
    expect(thinkFromCommand('Medium', 'off')).toBe('medium');
    expect(thinkFromCommand('loads', 'off')).toBeNull();
  });

  test('the levels match the core, in order', () => {
    expect(THINK_LEVELS.map((l) => l.id)).toEqual(['off', 'low', 'medium', 'high', 'max']);
    for (const l of THINK_LEVELS) expect(thinkLevel(l.id)).toBe(l.id);
  });

  test('without the core (browser preview), Low and Medium skip the draft and check', () => {
    expect(passesFor('low').check).toBe(false);
    expect(passesFor('medium').check).toBe(false);
    expect(passesFor('high').check).toBe(true);
    expect(passesFor('max').review).toBeGreaterThan(passesFor('high').review);
  });
});
