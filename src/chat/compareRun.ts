// 0.29.0 Compare: runs each answer on its own engine, server or cloud service (chat/compare.ts decides
// the order). Every answer streams on its own, so one slow or failing model never holds up the others.

import type { ChatTurn, ChatStats } from '../services/ollamaService';
import { ollamaClient } from '../services/ollamaService';
import { LlamaCppService } from '../services/llamacppService';
import { llamaOpts } from '../services/thinkSwitch';
import { authHeaderFromToken, llamacppToken } from '../services/engineConfig';
import { cloudKey } from '../services/cloud';
import { ensureChat } from '../lib/builtins';
import { rpc } from '../lib/core';
import { answerCtx, howItRuns, pairCandidate, runPlan, thinkFor, type CompareAnswer, type CompareTarget } from './compare';
import { sharedChatModel } from '../lib/share';
import { rememberEngineKey } from '../services/engineKeys';

const trim = (u: string) => u.trim().replace(/\/+$/, '').replace(/\/v1$/, '');

export interface StreamOpts {
  numCtx: number; signal: AbortSignal;
  /** A built-in server already started for this answer (the second engine of a pair). */
  url?: string;
  /** The OpenAI-style address chat uses now: its key is the one saved for "your server". */
  currentUrl?: string;
}

/** Streams one answer from wherever its model runs. Returns the whole answer. */
export async function streamTarget(t: CompareTarget, turns: ChatTurn[], o: StreamOpts, h: { onToken: (text: string) => void; onThinking?: () => void; onLoaded?: () => void; onStats?: (s: ChatStats) => void }): Promise<string> {
  let acc = '';
  const base = { model: t.model, temperature: t.temperature, numCtx: o.numCtx, signal: o.signal, onThinking: () => h.onThinking?.() };
  const think = thinkFor(t.think);
  let stream: AsyncGenerator<string, void, unknown>;
  if (t.backend === 'ollama') {
    stream = ollamaClient.streamChat(turns, { ...base, think: think || undefined }, h.onStats);
  } else {
    let url = o.url ?? t.url ?? '';
    if (t.backend === 'builtin' && !o.url) url = await ensureChat(t.model, o.numCtx);
    if (o.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    const key = t.backend === 'llamacpp' ? cloudKey(url) || (o.currentUrl && trim(o.currentUrl) === trim(url) ? llamacppToken() : '') : '';
    const svc = new LlamaCppService(() => url, () => (key ? authHeaderFromToken(key) : null));
    stream = svc.streamChat(turns, llamaOpts({ ...base, think: think || false }), h.onStats);
  }
  h.onLoaded?.();
  for await (const tok of stream) { acc += tok; h.onToken(acc); }
  return acc;
}

export interface RunHooks {
  patch: (i: number, p: Partial<CompareAnswer>) => void;
}

/**
 * Runs every answer. Cloud answers start at once. On this PC, two built-in models start together when
 * the core says both fit on the graphics card; everything else on this PC waits its turn.
 * Returns how it ran, in words.
 */
export async function runAnswers(targets: CompareTarget[], turnsFor: (t: CompareTarget, i: number) => ChatTurn[], hooks: RunHooks, signal: AbortSignal, o: { canPair: boolean; currentUrl?: string; onHow?: (how: string) => void }): Promise<string> {
  const turns = targets.map((t, i) => turnsFor(t, i));
  const numCtx = answerCtx(Math.max(0, ...turns.map((ts) => ts.reduce((n, x) => n + x.content.length, 0))));
  // Two built-in models at once only where the core finds room for both (big cards, Macs with lots of memory).
  let pair: [number, number] | null = null;
  const urls = new Map<number, string>();
  const cand = o.canPair ? pairCandidate(targets) : null;
  if (cand) {
    hooks.patch(cand[0], { status: 'loading', note: 'Checking whether two models fit on your graphics card' });
    try {
      const r = await rpc<{ urls: [string, string] | null; key?: string }>('chat_pair', { a: targets[cand[0]].model, b: targets[cand[1]].model, ctx: numCtx });
      for (const u of r.urls ?? []) rememberEngineKey(u, r.key);
      if (r.urls) { pair = cand; urls.set(cand[0], r.urls[0]); urls.set(cand[1], r.urls[1]); }
    } catch { /* runs one after another */ }
    hooks.patch(cand[0], { note: undefined });
  }
  const how = howItRuns(targets, pair);
  o.onHow?.(how);
  const { now, queue } = runPlan(targets, pair);
  queue.forEach((i, k) => hooks.patch(i, { status: 'waiting', note: k === 0 && !now.some((n) => !targets[n].remote) ? undefined : 'Starts when the answer before it on this PC finishes' }));

  // 0.42: while chat is shared with the network, Lotus's engine runs only the shared model.
  const shared = sharedChatModel();
  const one = async (i: number) => {
    const t = targets[i];
    if (signal.aborted) { hooks.patch(i, { status: 'stopped', note: undefined }); return; }
    if (shared && t.backend === 'builtin' && t.model !== shared) { hooks.patch(i, { status: 'error', error: `Lotus is sharing ${shared} with your network, so this model can't run until sharing is off (Settings → Models).`, note: undefined }); return; }
    hooks.patch(i, { status: 'loading', note: t.backend === 'builtin' && !urls.has(i) ? 'Loading the model' : undefined });
    const t0 = performance.now();
    try {
      const text = await streamTarget(t, turns[i], { numCtx, signal, url: urls.get(i), currentUrl: o.currentUrl }, {
        onLoaded: () => hooks.patch(i, { note: undefined }),
        onThinking: () => hooks.patch(i, { status: 'thinking' }),
        onToken: (acc) => hooks.patch(i, { status: 'writing', content: acc }),
        onStats: (st) => hooks.patch(i, { tokensPerSec: st.tokensPerSec, durationMs: st.durationMs }),
      });
      hooks.patch(i, text.trim() ? { status: 'done', content: text, durationMs: Math.round(performance.now() - t0) } : { status: 'error', error: 'The model gave an empty answer.' });
    } catch (e) {
      hooks.patch(i, signal.aborted ? { status: 'stopped', note: undefined } : { status: 'error', error: (e as Error).message, note: undefined });
    }
  };

  const localNow = now.filter((i) => !targets[i].remote);
  const remote = now.filter((i) => targets[i].remote).map(one);
  const local = (async () => {
    await Promise.all(localNow.map(one));
    // The second engine's memory goes back before the next model on this PC loads.
    if (pair) await rpc('chat_side_stop').catch(() => undefined);
    for (const i of queue) await one(i);
  })();
  await Promise.all([...remote, local]);
  return how;
}
