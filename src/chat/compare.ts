// 0.29.0 Compare and combine: ask once and see two or three answers side by side (from presets, models
// on this PC or cloud models), keep the best one, or let one model combine the best parts of all of
// them into one reply ("mixture of agents"). Also two chats side by side, each with its own model.
//
// Every computer: answers from cloud services start at once. Answers on this PC run one after another
// (a PC runs one chat model at a time), except on a graphics card with room for two built-in models,
// where the core starts a second engine and both answer together (core: Builtins.ensurePair).
//
// DOM-free so the core's tests can import it (core/test/v029-compare.test.ts).

import type { ChatMessage } from '../types/lotus';
import type { ModelPreset } from './presets';
import { isThinkLevel, type ThinkLevel } from './thinkLevel';
import { isLocalUrl } from '../lib/netPolicy';
import { addBranch } from './branching';
import { prettyModelName } from '../models/names';

/** What can answer: what is chosen now, a preset, or another model on the same engine. */
export type ComparePick = string; // 'current' | 'preset:<id>' | 'model:<id>'

export interface CompareTarget {
  /** The pick it came from. */
  key: ComparePick;
  /** "Fast coder" or the model's name. */
  label: string;
  model: string;
  backend: 'builtin' | 'ollama' | 'llamacpp';
  url?: string;
  temperature: number;
  think: ThinkLevel;
  /** '' = the chat's own personality. */
  personalityId: string;
  /** Runs on a computer other than this one. */
  remote: boolean;
  /** "On this PC" or "Cloud: OpenAI". */
  where: string;
}

export type AnswerStatus = 'waiting' | 'loading' | 'thinking' | 'writing' | 'done' | 'error' | 'stopped';

export interface CompareAnswer {
  key: ComparePick; label: string; where: string; model: string; remote: boolean;
  content: string; status: AnswerStatus; error?: string;
  /** Why it waits (shown under the name): "Starts when the first one finishes". */
  note?: string;
  tokensPerSec?: number; durationMs?: number;
}

export interface CompareData {
  answers: CompareAnswer[];
  /** Combine into one reply: who writes it, and how far it got. The reply itself is the message's content. */
  combine?: { label: string; where: string; status: AnswerStatus; error?: string };
  /** How the answers ran on this PC, in words. */
  how?: string;
  /**
   * 0.41 Blind test (was Arena in Models): the answers show as "Answer A, B, C" in a shuffled order, with
   * no names, places or speeds, until you keep one. `order[k]` is the answer shown in position k.
   */
  blind?: { order: number[] };
}

/** Remembered choices (settings.compare). */
export interface CompareSettings { picks: ComparePick[]; combine: boolean; combiner: ComparePick; blind: boolean }
export const DEFAULT_COMPARE: CompareSettings = { picks: [], combine: false, combiner: 'current', blind: false };
export const MAX_ANSWERS = 3;

export interface ResolveCtx {
  presets: ModelPreset[];
  selectedModel: string; llmBackend: 'builtin' | 'ollama' | 'llamacpp'; llamacppUrl: string; temperature: number;
  /** This chat's thinking level and personality (used by 'current' and 'model:' picks). */
  think: ThinkLevel; personalityId?: string;
  ollamaUrl?: string;
  serviceName?: (url: string) => string | undefined;
}

const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return u; } };

function remoteOf(backend: CompareTarget['backend'], url: string | undefined, ollamaUrl?: string): boolean {
  if (backend === 'builtin') return false;
  const u = backend === 'ollama' ? ollamaUrl ?? 'http://127.0.0.1:11434' : url ?? '';
  return !!u && !isLocalUrl(u);
}

function whereOf(backend: CompareTarget['backend'], url: string | undefined, remote: boolean, serviceName?: (url: string) => string | undefined): string {
  if (!remote) return 'On this PC';
  if (backend === 'ollama') return 'Ollama on another computer';
  return `Cloud: ${(url && serviceName?.(url)) || hostOf(url ?? '')}`;
}

/** A pick as something that can answer; null when it no longer exists (a deleted preset, no model). */
export function resolvePick(pick: ComparePick, c: ResolveCtx): CompareTarget | null {
  if (pick === 'current' || pick.startsWith('model:')) {
    const model = pick === 'current' ? c.selectedModel : pick.slice(6);
    if (!model) return null;
    const url = c.llmBackend === 'llamacpp' ? c.llamacppUrl : undefined;
    const remote = remoteOf(c.llmBackend, url, c.ollamaUrl);
    return {
      key: pick, label: prettyModelName(model) || model, model, backend: c.llmBackend, url,
      temperature: c.temperature, think: c.think, personalityId: c.personalityId ?? '', remote, where: whereOf(c.llmBackend, url, remote, c.serviceName),
    };
  }
  if (pick.startsWith('preset:')) {
    const p = c.presets.find((x) => x.id === pick.slice(7));
    if (!p || !p.model) return null;
    const url = p.backend === 'llamacpp' ? p.url ?? c.llamacppUrl : undefined;
    const remote = remoteOf(p.backend, url, c.ollamaUrl);
    return {
      key: pick, label: p.name, model: p.model, backend: p.backend, url,
      temperature: Number.isFinite(p.temperature) ? Math.min(2, Math.max(0, p.temperature)) : c.temperature,
      think: isThinkLevel(p.thinkLevel) ? p.thinkLevel : 'off', personalityId: p.personalityId || (c.personalityId ?? ''), remote, where: whereOf(p.backend, url, remote, c.serviceName),
    };
  }
  return null;
}

/** The picks that still resolve, without repeats, at most three. */
export function resolvePicks(picks: ComparePick[], c: ResolveCtx): CompareTarget[] {
  const out: CompareTarget[] = [];
  for (const p of picks) {
    if (out.length >= MAX_ANSWERS || out.some((t) => t.key === p)) continue;
    const t = resolvePick(p, c);
    if (t) out.push(t);
  }
  return out;
}

/** Keeps only well-formed saved choices (settings come from disk and backups). */
export function cleanCompare(v: unknown): CompareSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<CompareSettings>;
  const ok = (p: unknown): p is string => typeof p === 'string' && (p === 'current' || /^(preset|model):./.test(p));
  const picks = Array.isArray(o.picks) ? [...new Set(o.picks.filter(ok))].slice(0, MAX_ANSWERS) : [];
  return { picks, combine: o.combine === true, combiner: ok(o.combiner) ? o.combiner : 'current', blind: o.blind === true };
}

// ── 0.41 Blind test ────────────────────────────────────────────────────

/** A shuffled showing order for n answers (Fisher–Yates; `rand` for tests). Never the plain order when n > 1, so position never gives a model away. */
export function blindOrder(n: number, rand: () => number = Math.random): number[] {
  const base = Array.from({ length: n }, (_, i) => i);
  if (n < 2) return base;
  for (let tries = 0; tries < 8; tries++) {
    const a = [...base];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    if (a.some((v, i) => v !== i)) return a;
  }
  return [...base.slice(1), base[0]];
}

/** Letter shown for answer `i` in a blind test: "Answer B". */
export function blindLabel(order: number[], i: number): string {
  const k = order.indexOf(i);
  return `Answer ${String.fromCharCode(65 + (k < 0 ? i : k))}`;
}

/** A blind pick, kept for the scoreboard in Models (same shape as the old Arena history). */
export interface BlindRecord { id: string; ts: number; prompt: string; winner: string | null; results: { model: string; ttft: number | null; tps: number | null; total: number | null }[]; from?: 'blind' | 'speed' }

/** What a blind pick adds to the scoreboard: who won, out of which models. Null when it wasn't blind or nothing was picked. */
export function blindPick(m: ChatMessage, prompt: string, choice: number | 'combined', ts = Date.now()): BlindRecord | null {
  const c = m.compare;
  if (!c?.blind || typeof choice !== 'number') return null;
  const won = c.answers[choice];
  if (!won || won.status !== 'done') return null;
  const done = c.answers.filter((a) => a.status === 'done');
  if (done.length < 2) return null;
  return {
    id: `blind-${m.id}`, ts, prompt: prompt.slice(0, 300), winner: won.label, from: 'blind',
    results: done.map((a) => ({ model: a.label, ttft: null, tps: a.tokensPerSec && a.tokensPerSec < 2000 ? a.tokensPerSec : null, total: a.durationMs ?? null })),
  };
}

/** The scoreboard: wins out of blind picks per model, and average speed from every run. Best first. */
export function scoreboard(history: BlindRecord[]): { model: string; wins: number; picks: number; tps: number | null }[] {
  const m = new Map<string, { wins: number; picks: number; tps: number[] }>();
  for (const h of history) for (const r of h.results) {
    const e = m.get(r.model) ?? { wins: 0, picks: 0, tps: [] };
    if (h.winner) { e.picks++; if (h.winner === r.model) e.wins++; }
    if (r.tps) e.tps.push(r.tps);
    m.set(r.model, e);
  }
  return [...m.entries()].map(([model, e]) => ({ model, wins: e.wins, picks: e.picks, tps: e.tps.length ? Math.round(e.tps.reduce((a, b) => a + b, 0) / e.tps.length) : null }))
    .sort((a, b) => (b.picks ? b.wins / b.picks : -1) - (a.picks ? a.wins / a.picks : -1) || b.wins - a.wins || (b.tps ?? 0) - (a.tps ?? 0));
}

/** Same model on the same engine and server: these two can't run at once (one engine, one model). */
const sameEngine = (a: CompareTarget, b: CompareTarget) => a.backend === b.backend && (a.url ?? '') === (b.url ?? '');

/**
 * The order answers run in. Cloud and other-computer answers start at once; answers on this PC wait
 * their turn. `pair`: two built-in models that both fit on the graphics card (asked from the core);
 * those two start together.
 */
export function runPlan(targets: CompareTarget[], pair?: [number, number] | null): { now: number[]; queue: number[] } {
  const now: number[] = [], queue: number[] = [];
  targets.forEach((t, i) => {
    if (t.remote || (pair && pair.includes(i))) now.push(i);
    else queue.push(i);
  });
  return { now, queue };
}

/** The first two built-in answers with different models: the pair that may run together on a big card. */
export function pairCandidate(targets: CompareTarget[]): [number, number] | null {
  const local = targets.map((t, i) => ({ t, i })).filter(({ t }) => t.backend === 'builtin' && !t.remote);
  for (let x = 0; x < local.length; x++) for (let y = x + 1; y < local.length; y++)
    if (local[x].t.model !== local[y].t.model && sameEngine(local[x].t, local[y].t)) return [local[x].i, local[y].i];
  return null;
}

/** How the answers will run, in plain words (shown before and while they run). */
export function howItRuns(targets: CompareTarget[], pair?: [number, number] | null): string {
  const { now, queue } = runPlan(targets, pair);
  const local = targets.filter((t) => !t.remote).length;
  if (!local) return 'All answers come from cloud services, so they arrive at the same time.';
  if (pair && queue.length === 0) return 'Your graphics card has room for both models, so they answer at the same time.';
  if (queue.length <= 1 && now.length) return 'The cloud answers arrive at once; the one on this PC runs next to them.';
  const parts = [
    pair ? 'Two models fit on your graphics card together and answer at the same time; the rest wait their turn.' : 'This PC runs one model at a time, so its answers come one after another.',
    queue.length >= 2 && !pair ? `With ${queue.length} on this PC it takes about ${queue.length} times as long as one answer, plus loading each model.` : '',
    now.length && !pair ? 'Cloud answers arrive at once.' : '',
  ];
  return parts.filter(Boolean).join(' ');
}

/** Context for a comparison answer: what the conversation needs plus room for the reply, in 4K steps. */
export function answerCtx(promptChars: number): number {
  const need = Math.ceil(promptChars / 3.5) + 2048;
  return Math.min(32768, Math.max(8192, Math.ceil(need / 4096) * 4096));
}

/** Thinking for a single-pass answer: Max is High here (checking twice belongs to the agent). */
export function thinkFor(level: ThinkLevel): false | 'low' | 'medium' | 'high' {
  return level === 'off' ? false : level === 'max' ? 'high' : level;
}

/**
 * Mixture of agents: the instruction that asks one model to combine the answers. Answers are numbered,
 * not named, so the combining model judges the words and not the model's name.
 */
export function combineRequest(question: string, answers: string[]): string {
  const list = answers.map((a, i) => `### Answer ${i + 1}\n${a.trim()}`).join('\n\n');
  return `${question.trim()}\n\n---\nSeveral assistants answered the message above. Their answers:\n\n${list}\n\n---\n`
    + 'Write the single best reply to the message above. Use what is correct and useful in each answer, fix anything that is wrong, '
    + 'keep the clearest wording, and leave out repetition. Answer the user directly, as one voice: do not mention the answers, '
    + 'the assistants or that you combined anything.';
}

/** The answers that finished with something to show. */
export const finished = (d: CompareData | undefined) => (d?.answers ?? []).filter((a) => a.status === 'done' && a.content.trim());

const asReply = (base: ChatMessage, k: string, content: string, from: string, a?: CompareAnswer): ChatMessage => ({
  id: `${base.id}-${k}`, role: 'assistant', content, timestamp: base.timestamp, from,
  ...(a?.tokensPerSec ? { tokensPerSec: a.tokensPerSec } : {}), ...(a?.durationMs ? { durationMs: a.durationMs } : {}),
});

/**
 * Keep one answer: it becomes the reply, and the other answers (and the combined reply, if there is
 * one) stay as its other versions (`< 1 / 3 >` under the reply), so nothing is lost.
 * `choice`: an answer's index, or 'combined'. Only for the last reply of the chat.
 */
export function keepAnswer(messages: ChatMessage[], aiId: string, choice: number | 'combined'): ChatMessage[] {
  const j = messages.findIndex((m) => m.id === aiId);
  const ai = messages[j];
  if (j < 1 || !ai?.compare || j !== messages.length - 1) return messages;
  const done = ai.compare.answers.map((a, i) => ({ a, i })).filter(({ a }) => a.status === 'done' && a.content.trim());
  const replies: { key: number | 'combined'; msg: ChatMessage }[] = done.map(({ a, i }) => ({ key: i, msg: asReply(ai, `a${i}`, a.content, `${a.label} · ${a.where}`, a) }));
  if (ai.content.trim() && ai.compare.combine) replies.unshift({ key: 'combined', msg: asReply(ai, 'mix', ai.content, `Combined by ${ai.compare.combine.label} from ${done.length} answers`) });
  const chosen = replies.find((r) => r.key === choice) ?? replies[0];
  if (!chosen) return messages;
  const others = replies.filter((r) => r !== chosen);
  const user = messages[j - 1];
  const { branch: _b, ...plainUser } = user;
  // The live tail becomes the first other answer, then each other one, then the chosen one on top.
  let out = [...messages.slice(0, j), others[0]?.msg ?? chosen.msg];
  for (const r of others.slice(1)) out = addBranch(out, j - 1, [plainUser, r.msg]);
  if (others.length) out = addBranch(out, j - 1, [plainUser, chosen.msg]);
  return out;
}

/** Before the next message: a comparison nobody picked from keeps its combined reply, or its first answer. */
export function settleCompare(messages: ChatMessage[]): ChatMessage[] {
  const last = messages[messages.length - 1];
  if (!last?.compare || last.isStreaming) return messages;
  if (!finished(last.compare).length && !last.content.trim()) return messages;
  return keepAnswer(messages, last.id, last.content.trim() && last.compare.combine ? 'combined' : 0);
}

/** After a restart nothing is running any more. */
export function stopCompare(m: ChatMessage): ChatMessage {
  if (!m.compare) return m;
  const stop = (s: AnswerStatus): AnswerStatus => (s === 'done' || s === 'error' ? s : 'stopped');
  return { ...m, compare: { ...m.compare, answers: m.compare.answers.map((a) => ({ ...a, status: stop(a.status), note: undefined })), ...(m.compare.combine ? { combine: { ...m.compare.combine, status: stop(m.compare.combine.status) } } : {}) } };
}

// ── Two chats side by side ─────────────────────────────────────────────

/** One side's conversation: your messages and that side's replies. */
export function laneHistory(messages: ChatMessage[], lane: 0 | 1): ChatMessage[] {
  return messages.filter((m) => m.role === 'user' || (m.role === 'assistant' && (m.lane ?? 0) === lane));
}

/** Rows for the split view: each message you sent with the two replies to it. */
export function laneRows(messages: ChatMessage[]): { user: ChatMessage; replies: [ChatMessage | undefined, ChatMessage | undefined] }[] {
  const rows: { user: ChatMessage; replies: [ChatMessage | undefined, ChatMessage | undefined] }[] = [];
  for (const m of messages) {
    if (m.role === 'user') rows.push({ user: m, replies: [undefined, undefined] });
    else if (m.role === 'assistant' && rows.length) rows[rows.length - 1].replies[(m.lane ?? 0) as 0 | 1] = m;
  }
  return rows;
}
