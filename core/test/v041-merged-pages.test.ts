// 0.41 (critique #11): look-alike pages merged. Routines and Automations are one page in Tasks
// ("On a schedule" and "When something happens"), and Models' Arena blind test moved into Chat's Compare;
// Models keeps a speed test and a scoreboard fed by blind picks.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { blindLabel, blindOrder, blindPick, cleanCompare, scoreboard, type BlindRecord, type CompareAnswer } from '../../src/chat/compare';
import type { ChatMessage } from '../../src/types/lotus';

const src = (p: string) => readFileSync(resolve(import.meta.dir, '../..', p), 'utf8');
const ans = (label: string, extra: Partial<CompareAnswer> = {}): CompareAnswer => ({ key: `model:${label}`, label, where: 'On this PC', model: label, remote: false, content: `${label} says hi`, status: 'done', ...extra });
const msg = (answers: CompareAnswer[], blind = true): ChatMessage => ({ id: 'assistant-1', role: 'assistant', content: '', timestamp: 'now', compare: { answers, ...(blind ? { blind: { order: [1, 0, 2].slice(0, answers.length) } } : {}) } });

describe('blind test in Compare', () => {
  test('the showing order is a real shuffle, never the plain order', () => {
    for (let n = 2; n <= 3; n++) for (let k = 0; k < 50; k++) {
      const o = blindOrder(n);
      expect([...o].sort()).toEqual(Array.from({ length: n }, (_, i) => i));
      expect(o.some((v, i) => v !== i)).toBe(true);
    }
    // Even a random source stuck on one value can't leave it unshuffled.
    expect(blindOrder(3, () => 0.999).some((v, i) => v !== i)).toBe(true);
    expect(blindOrder(1)).toEqual([0]);
  });
  test('letters follow the showing order', () => {
    expect(blindLabel([2, 0, 1], 2)).toBe('Answer A');
    expect(blindLabel([2, 0, 1], 0)).toBe('Answer B');
    expect(blindLabel([2, 0, 1], 1)).toBe('Answer C');
  });
  test('the setting is remembered, and off unless set', () => {
    expect(cleanCompare({}).blind).toBe(false);
    expect(cleanCompare({ blind: true }).blind).toBe(true);
    expect(cleanCompare({ blind: 'yes' }).blind).toBe(false);
  });
  test('keeping an answer in a blind test counts as a win', () => {
    const r = blindPick(msg([ans('Qwen', { tokensPerSec: 40, durationMs: 3000 }), ans('Gemma', { tokensPerSec: 9999 })]), 'Which is bigger?', 1, 5)!;
    expect(r).toMatchObject({ id: 'blind-assistant-1', ts: 5, prompt: 'Which is bigger?', winner: 'Gemma', from: 'blind' });
    expect(r.results).toEqual([{ model: 'Qwen', ttft: null, tps: 40, total: 3000 }, { model: 'Gemma', ttft: null, tps: null, total: null }]);
  });
  test('no win without a real blind pick', () => {
    const two = [ans('Qwen'), ans('Gemma')];
    expect(blindPick(msg(two, false), 'q', 0)).toBeNull();           // not blind
    expect(blindPick(msg(two), 'q', 'combined')).toBeNull();          // kept the combined reply
    expect(blindPick(msg([ans('Qwen'), ans('Gemma', { status: 'error' })]), 'q', 0)).toBeNull(); // only one answered
    expect(blindPick(msg([ans('Qwen'), ans('Gemma', { status: 'error' })]), 'q', 1)).toBeNull();
  });
  test('scoreboard: wins only from picks, speed from every run, best first', () => {
    const h: BlindRecord[] = [
      { id: 'a', ts: 1, prompt: 'p', winner: 'Gemma', from: 'blind', results: [{ model: 'Qwen', ttft: null, tps: 40, total: null }, { model: 'Gemma', ttft: null, tps: null, total: null }] },
      { id: 'b', ts: 2, prompt: 'p', winner: 'Gemma', from: 'blind', results: [{ model: 'Qwen', ttft: null, tps: null, total: null }, { model: 'Gemma', ttft: null, tps: 20, total: null }] },
      { id: 'c', ts: 3, prompt: 'p', winner: null, from: 'speed', results: [{ model: 'Qwen', ttft: 100, tps: 60, total: 900 }, { model: 'Llama', ttft: 90, tps: 80, total: 800 }] },
    ];
    expect(scoreboard(h)).toEqual([
      { model: 'Gemma', wins: 2, picks: 2, tps: 20 },
      { model: 'Qwen', wins: 0, picks: 2, tps: 50 },
      { model: 'Llama', wins: 0, picks: 0, tps: 80 },
    ]);
  });
  test('the Compare card hides names, places and speeds while blind', () => {
    const v = src('src/components/chat/CompareView.tsx');
    expect(v).toContain('hidden={c.blind ? blindLabel(c.blind.order, i) : undefined}');
    expect(v).toContain('{!hidden && <Where');
    expect(v).toContain("ms={hidden ? undefined : a.durationMs}");
    expect(src('src/components/chat/ChatTools.tsx')).toContain('Blind test');
    expect(src('src/hooks/useChat.ts')).toContain('blind: { order: blindOrder(o.targets.length) }');
    expect(src('src/hooks/useChat.ts')).toContain('if (rec) addScore(rec);');
  });
  test('Models keeps a speed test, with no second blind test', () => {
    const m = src('src/components/workspaces/ModelsWorkspace.tsx');
    expect(m).toContain("label: 'Speed Test'");
    expect(m).not.toContain('Arena & Benchmark');
    expect(m).not.toContain('This one is better');
    expect(m).not.toContain('setBlind');
    expect(src('src/chat/blindScores.ts')).toContain("'lotus.arena.history.v1'"); // old votes still count
  });
});

describe('Routines are part of Automations', () => {
  const t = src('src/components/workspaces/TasksWorkspace.tsx');
  test('one sidebar entry, two halves', () => {
    expect(t).not.toContain("label: 'Routines'");
    expect(t).toContain("{ id: 'automations', label: 'Automations'");
    expect(t).toContain("label: `On a schedule");
    expect(t).toContain("label: `When something happens");
    expect(t).toContain("t.id === 'automations' && tab === 'routines'"); // the entry stays lit on the schedule half
  });
  test('the automation editor sends schedules to "On a schedule"', () => {
    expect(src('src/components/tasks/AutomationsView.tsx')).toContain("x.kind !== 'schedule' || t.kind === 'schedule'");
  });
  test('nothing points people to the old Routines page', () => {
    for (const f of ['src/island/Island.tsx', 'core/src/tools/routines.ts', 'src/plugins/builtin/index.ts']) expect(src(f)).not.toMatch(/Tasks → Routines|Lotus Routines/);
  });
});
