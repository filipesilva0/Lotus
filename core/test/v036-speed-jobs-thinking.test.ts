// 0.36.0 (critique #1): a Work job that makes a picture or a video clip used to die right after it on cards
// under 16 GB (24 GB for video): the picture switched the chat model off, and the job kept calling the old
// address. Every model turn now asks the engine for the chat model again.

import { describe, expect, test } from 'bun:test';
import { runAgent } from '../src/agent/loop';
import { Registry } from '../src/agent/registry';
import type { Tool } from '../src/agent/types';

/** A fake llama-server farm: only the address in `live.url` answers; the reply comes from `script`. */
function farm(script: (body: { messages: { role: string; content: unknown }[] }, n: number) => string | { call: string; args: Record<string, unknown> }) {
  const live = { url: 'http://127.0.0.1:1001', calls: [] as string[] };
  let n = 0;
  const fetch = async (url: string, init?: RequestInit) => {
    live.calls.push(url);
    if (!url.startsWith(live.url)) throw new TypeError('fetch failed: connection refused');
    const body = JSON.parse(String(init?.body ?? '{}'));
    const out = script(body, n++);
    const chunks = typeof out === 'string'
      ? [{ choices: [{ delta: { content: out } }] }]
      : [{ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: out.call.replace('.', '_'), arguments: JSON.stringify(out.args) } }] } }] }];
    const sse = [...chunks, { choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 5 } }].map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { live, fetch: fetch as unknown as typeof globalThis.fetch };
}

describe('the chat model comes back after a picture (critique #1)', () => {
  test('a picture that switches the chat model off: the next step goes to the restarted model, and the job finishes', async () => {
    const f = farm((_b, n) => (n === 0 ? { call: 'image.generate', args: { prompt: 'a red bicycle' } } : n === 1 ? { call: 'files.write', args: { path: 'caption.md', content: 'A red bicycle.' } } : 'Done: the picture and caption.md.'));
    let running = true;
    let restarts = 0;
    const ensure = async () => { if (!running) { running = true; restarts++; f.live.url = `http://127.0.0.1:${2000 + restarts}`; } return f.live.url; };
    const image: Tool = { name: 'image.generate', label: 'Making a picture', risk: 'write', description: 'Make a picture.', parameters: { type: 'object', properties: { prompt: { type: 'string', description: 'What to draw.' } }, required: ['prompt'] },
      // What the built-in engine does on a card under 16 GB: the chat model is switched off first.
      async run() { running = false; return { ok: true, text: 'Saved picture.png', summary: 'Picture made' }; } };
    const write: Tool = { name: 'files.write', label: 'Writing', risk: 'write', description: 'Write a file.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'File.' }, content: { type: 'string', description: 'Text.' } }, required: ['path', 'content'] },
      async run() { return { ok: true, text: 'Wrote caption.md', summary: 'Saved caption.md' }; } };
    const registry = new Registry([image, write]);
    const llm = { backend: 'llamacpp' as const, nativeTools: true, url: f.live.url, fetch: f.fetch, ready: async () => { const u = await ensure(); llm.url = u; return u; } };
    const out = await runAgent({ runId: 'r1', model: 'gemma', messages: [{ role: 'system', content: 'You are Lotus.' }, { role: 'user', content: 'Make one picture of a red bicycle, then write a caption in caption.md.' }], tools: [image, write], approval: 'auto', rules: [] },
      { llm, registry, ctx: { db: null as never, studio: '/tmp', folders: ['/tmp'], kvSet: () => undefined, kvGet: () => null, fetch: f.fetch, memoryOn: false }, signal: new AbortController().signal, emit: () => undefined, record: () => undefined, approve: async () => true });
    expect(restarts).toBe(1);
    expect(out.finished).toBe(true);
    expect(out.steps.map((s) => `${s.tool}:${s.status}`)).toEqual(['image.generate:done', 'files.write:done']);
    expect(out.content).toContain('caption.md');
    // Nothing was sent to the old address after the picture.
    expect(f.live.calls.slice(1).every((u) => u.startsWith('http://127.0.0.1:2001'))).toBe(true);
  });
});

// ── critique #2: the start of every request stays the same, so the engine keeps it read ──────────────
import { historyTurns, NOTES_OPEN, stableSystem, withNotes, withoutNotes } from '../../src/chat/promptCache';
import { standingInstructions } from '../../src/memory/layers';
import { AgentService, ALL_TOOLS } from '../src/agent/service';
import { openDb } from '../src/db';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('a request starts like the one before (critique #2)', () => {
  const settings = { systemPrompt: 'You are Mia.', personalities: [], replyStyle: undefined, agentTools: true } as never;
  test('the system prompt is the same for every message; notes go in front of the newest message only', () => {
    const day = new Date(2026, 11, 2, 9);
    const a = stableSystem(settings, {}, day);
    expect(stableSystem(settings, {}, new Date(2026, 11, 2, 23))).toBe(a);
    const history = [{ role: 'user' as const, content: 'hi' }, { role: 'assistant' as const, content: 'Hello!' }, { role: 'user' as const, content: 'why is the sky blue' }];
    const t1 = withNotes([{ role: 'system', content: a }, ...historyTurns(history)], '\n\nWhat you remember: likes cats');
    expect(t1[0].content).toBe(a);
    expect(t1[1].content).toBe('hi');
    expect(t1[3].content.startsWith(NOTES_OPEN)).toBe(true);
    expect(t1[3].content.endsWith('why is the sky blue')).toBe(true);
    expect(withoutNotes(t1[3].content)).toBe('why is the sky blue');
    // The next message: everything up to the previous user message is exactly as before.
    const t2 = withNotes([{ role: 'system', content: a }, ...historyTurns([...history, { role: 'assistant', content: 'Rayleigh.' }, { role: 'user', content: 'and sunsets?' }])], '\n\nOther notes');
    expect(t2.slice(0, 3)).toEqual(t1.slice(0, 3));
    expect(withNotes(t1, '   ')).toEqual(t1);
  });
  test('standing instructions come in a fixed order whatever the message', () => {
    const m = (id: string, ts: number, source: 'user' | 'auto', tier?: 'chat', chatId?: string) => ({ id, text: `rule ${id}`, kind: 'instruction' as const, ts, source, tier, chatId });
    const all = [m('b', 2, 'auto'), m('a', 1, 'user'), m('c', 3, 'user', 'chat', 'other')];
    expect(standingInstructions(all, 'this').map((x) => x.id)).toEqual(['a', 'b']);
    expect(standingInstructions(all, 'other').map((x) => x.id)).toEqual(['a', 'c', 'b']);
  });
  test('tools picked by words stay once the chat used the words (the tool list stays the same)', () => {
    const svc = new AgentService({ db: openDb(mkdtempSync(join(tmpdir(), 'lotus-v036-'))), studio: mkdtempSync(join(tmpdir(), 'lotus-v036s-')), broadcast: () => undefined });
    const names = (prompt: string, msgs: string[]) => svc.toolsFor({ prompt, messages: msgs.map((c) => ({ role: 'user' as const, content: c })) }).map((t) => t.name);
    expect(names('make me an avatar', [])).toContain('avatar.create');
    expect(names('thanks', ['make me an avatar'])).toContain('avatar.create');
    // Lotus's own notes don't count as the user's words.
    expect(names('thanks', [`${NOTES_OPEN}\nThe user likes faces\n</lotus_notes>\n\nhello`])).not.toContain('avatar.create');
    expect(ALL_TOOLS.length).toBeGreaterThan(10);
  });
});

describe('warm-up while the user types (critique #2)', () => {
  test('one request, one token, the same system prompt and tools as the real reply', async () => {
    const bodies: { messages: { role: string; content: unknown }[]; tools?: unknown[]; max_tokens?: number }[] = [];
    const fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi.' } }] })}\n\ndata: [DONE]\n\n`);
    }) as unknown as typeof globalThis.fetch;
    const write: Tool = { name: 'files.write', label: 'Writing', risk: 'write', description: 'Write a file.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'File.' } }, required: ['path'] }, async run() { return { ok: true, text: 'ok', summary: 'ok' }; } };
    const deps = { llm: { backend: 'llamacpp' as const, nativeTools: true, url: 'http://x', fetch }, registry: new Registry([write]), ctx: { db: null as never, studio: '/tmp', folders: ['/tmp'], kvSet: () => undefined, kvGet: () => null, fetch, memoryOn: false }, signal: new AbortController().signal, emit: () => undefined, record: () => undefined, approve: async () => true };
    const sys = { role: 'system' as const, content: 'You are Lotus.' };
    const out = await runAgent({ runId: 'w', model: 'm', warm: true, messages: [sys, { role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello' }, { role: 'user', content: '' }], tools: [write], approval: 'auto', rules: [], canThink: false }, deps);
    expect(out.steps).toEqual([]);
    await runAgent({ runId: 'r', model: 'm', messages: [sys, { role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello' }, { role: 'user', content: 'and now?' }], tools: [write], approval: 'auto', rules: [], canThink: false }, deps);
    expect(bodies.length).toBe(2);
    expect(bodies[0].max_tokens).toBe(1);
    expect(bodies[0].messages[0]).toEqual(bodies[1].messages[0]);
    expect(bodies[0].messages.slice(0, 3)).toEqual(bodies[1].messages.slice(0, 3));
    expect(bodies[0].tools).toEqual(bodies[1].tools);
  });
});
