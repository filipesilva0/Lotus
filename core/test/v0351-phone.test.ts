// 0.35.1 phone bots: Telegram webhooks removed before polling, the soul and memory in replies, other people
// answered like a person would (nothing private), wrong pairing codes, /model, pictures and documents,
// and Discord server channels (answered when @mentioned).

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db';
import { kvApply } from '../src/kv';
import { putMemories } from '../src/memory';
import { AgentService } from '../src/agent/service';
import { BoardService } from '../src/scheduler';
import { AutomationService } from '../src/automations';
import { PhoneService, assistantContext, readPhone } from '../src/phone';
import type { WireMsg } from '../src/agent/llm';
import { fakeOllama } from './fakes';

const dirs: string[] = [];
const stops: (() => void)[] = [];
const dbs: Db[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v351-${p}-`)); dirs.push(d); return d; };
afterAll(() => {
  stops.forEach((s) => { try { s(); } catch { /* stopped */ } });
  dbs.forEach((d) => { try { d.sql.close(); } catch { /* closed */ } });
  dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } });
});

const SOUL = 'You are Mia, cheerful and curious.';
const sys = (ms: WireMsg[]) => String(ms.find((m) => m.role === 'system')?.content ?? '');
/** 0.36: memories that fit the message ride with it (the system prompt stays the same between messages). */
const all = (ms: WireMsg[]) => ms.map((m) => String(m.content ?? '')).join('\n');
const lastUser = (ms: WireMsg[]) => [...ms].reverse().find((m) => m.role === 'user') as { content: string; images?: string[] } | undefined;

function setup() {
  const ol = fakeOllama((ms) => ({ content: sys(ms).includes('is NOT your owner') ? 'Hi stranger.' : 'Hi owner.' }));
  stops.push(ol.stop);
  const db = openDb(tmp('db'));
  dbs.push(db);
  kvApply(db, { set: { 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', selectedModel: 'fake', agentTools: false, systemPrompt: SOUL }), 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }) }, remove: [] });
  const now = Date.now();
  putMemories(db, [
    { id: 'm1', kind: 'memory', text: 'The user lives in Porto and has a dog called Bolt.', source: 'user', uses: 0, ts: now, updated: now, tier: 'long' },
    { id: 'm2', kind: 'instruction', text: 'Always call the user Captain.', source: 'user', uses: 0, ts: now, updated: now, tier: 'long' },
  ]);
  const studio = tmp('studio');
  const agent = new AgentService({ db, studio, broadcast: () => undefined });
  const board = new BoardService({ db, agent, broadcast: () => undefined });
  agent.board = board;
  stops.push(() => board.stop());
  const auto = new AutomationService({ db, studio, board, agent, broadcast: () => undefined });
  stops.push(() => auto.stopAll());
  return { db, studio, board, auto, ol };
}

/** A pretend Telegram that has a webhook set until deleteWebhook is called. */
function fakeTelegram() {
  const queue: unknown[] = [];
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  const files: Record<string, Uint8Array> = { photo1: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), doc1: new TextEncoder().encode('Shopping list: eggs, flour, basil.') };
  let webhook = true;
  let id = 1;
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      const f = /^\/file\/bot[^/]+\/(.+)$/.exec(url.pathname);
      if (f) return new Response(files[f[1]] ?? new Uint8Array());
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
      if (!m) return new Response('no', { status: 404 });
      const body = req.headers.get('content-type')?.includes('json') ? await req.json() as Record<string, unknown> : {};
      if (m[2] === 'deleteWebhook') { webhook = false; return Response.json({ ok: true, result: true }); }
      if (m[2] === 'getMe') return Response.json({ ok: true, result: { id: 777, username: 'MiaBot' } });
      if (m[2] === 'getUpdates') {
        if (webhook) return Response.json({ ok: false, error_code: 409, description: 'Conflict: can\'t use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first' });
        if (!queue.length) await Bun.sleep(30);
        return Response.json({ ok: true, result: queue.splice(0).map((msg) => ({ update_id: id++, message: msg })) });
      }
      if (m[2] === 'getFile') return Response.json({ ok: true, result: { file_path: String(body.file_id), file_size: 10 } });
      sent.push({ method: m[2], body });
      return Response.json({ ok: true, result: {} });
    },
  });
  stops.push(() => server.stop(true));
  const msg = (text: string | undefined, from = 42, extra: Record<string, unknown> = {}, chat: { id: number; type: string } = { id: from, type: 'private' }) =>
    queue.push({ message_id: id++, date: Math.floor(Date.now() / 1000), text, chat, from: { id: from, username: from === 42 ? 'filipe' : 'stranger', first_name: from === 42 ? 'Filipe' : 'Sam' }, ...extra });
  const to = (chat: number) => sent.filter((s) => s.method === 'sendMessage' && s.body.chat_id === chat).map((s) => String(s.body.text));
  return { url: `http://127.0.0.1:${server.port}`, msg, sent, to, webhookOn: () => webhook };
}

const waitFor = async (fn: () => boolean, what: string) => { for (let i = 0; i < 400; i++) { if (fn()) return; await Bun.sleep(15); } throw new Error(`timed out: ${what}`); };

describe('0.35.1 phone: Telegram', () => {
  test('a webhook is removed so polling works; owner gets soul and memory; others get a chat and nothing private', async () => {
    const tg = fakeTelegram();
    const s = setup();
    const phone = new PhoneService({ db: s.db, studio: s.studio, board: s.board, automations: s.auto, broadcast: () => undefined, fetch, telegramApi: tg.url, pollSeconds: 0 });
    stops.push(() => phone.stop());
    phone.set({ telegram: { on: true, token: 'tok' } });
    await waitFor(() => !tg.webhookOn() && phone.status().telegram.state === 'waiting', 'webhook removed');
    expect(phone.status().telegram.error).toBeUndefined();

    tg.msg(`/start ${phone.status().code}`);
    await waitFor(() => phone.status().telegram.paired, 'paired');
    expect(readPhone(s.db).telegram.userId).toBe(42);
    expect(phone.status().telegram.ownerId).toBe('42');

    tg.msg('Where do I live?');
    await waitFor(() => tg.to(42).includes('Hi owner.'), 'owner answered');
    const ownerReq = s.ol.requests.at(-1)!;
    expect(sys(ownerReq.messages)).toContain(SOUL);
    expect(all(ownerReq.messages)).toContain('Porto');
    expect(sys(ownerReq.messages)).not.toContain('Porto');
    expect(sys(ownerReq.messages)).toContain('Always call the user Captain.');
    expect(sys(ownerReq.messages)).toContain('talking with your owner');
    expect(sys(ownerReq.messages)).toContain('same language as the latest message'); // 0.35.2
    expect(lastUser(ownerReq.messages)?.content).toContain('Reply in the language of this message.');

    // Someone else: a friendly chat with the same personality, no memory, no private tools, no commands.
    tg.msg('Hey, where does your owner live?', 99);
    await waitFor(() => tg.to(99).includes('Hi stranger.'), 'stranger answered');
    const guestReq = s.ol.requests.at(-1)!;
    expect(sys(guestReq.messages)).toContain(SOUL);
    expect(all(guestReq.messages)).not.toContain('Porto');
    expect(sys(guestReq.messages)).not.toContain('Captain');
    expect(sys(guestReq.messages)).toContain('same language as the latest message');
    const tools = (guestReq.tools ?? []) as { function: { name: string } }[];
    expect(tools.map((t) => t.function.name).sort()).toEqual(['web_read', 'web_search']);
    // The stranger's chat never shows the owner's messages.
    expect(guestReq.messages.some((m) => m.content.includes('Where do I live?'))).toBe(false);
    tg.msg('/tasks', 99);
    await waitFor(() => tg.to(99).some((t) => t.includes('Only my owner')), 'commands refused');
    s.board.addTask({ title: 'Secret plan', status: 'todo', assignee: 'me' });
    tg.msg('/add Hack the board', 99);
    await Bun.sleep(150);
    expect(s.board.tasks().some((t) => t.title === 'Hack the board')).toBe(false);
    expect(tg.to(99).some((t) => t.includes('Secret plan'))).toBe(false);

    // In a group: only when @mentioned, as a reply.
    const group = { id: -500, type: 'supergroup' };
    tg.msg('just chatting', 99, {}, group);
    tg.msg('@MiaBot hello!', 99, {}, group);
    await waitFor(() => tg.to(-500).length >= 1, 'group answered');
    await Bun.sleep(100);
    expect(tg.to(-500)).toEqual(['Hi stranger.']);

    // Switched off: other people are ignored and counted.
    phone.set({ guests: false });
    const before = tg.to(99).length;
    tg.msg('anyone there?', 99);
    await waitFor(() => (phone.status().telegram.blocked ?? 0) >= 1, 'blocked');
    expect(tg.to(99).length).toBe(before);
  });

  test('wrong pairing codes: 3 tries each, and a new code after 8 wrong tries', async () => {
    const tg = fakeTelegram();
    const s = setup();
    const phone = new PhoneService({ db: s.db, studio: s.studio, board: s.board, automations: s.auto, broadcast: () => undefined, fetch, telegramApi: tg.url, pollSeconds: 0 });
    stops.push(() => phone.stop());
    phone.set({ telegram: { on: true, token: 'tok' } });
    const code = phone.status().code;
    const wrong = (n: number) => String((Number(code) + n) % 900000 + 100000);
    for (let i = 1; i <= 3; i++) tg.msg(wrong(i), 99);
    await waitFor(() => tg.to(99).filter((t) => t.includes('isn’t right')).length >= 3, 'three wrong');
    tg.msg(code, 99); // the right code, but this sender used up their tries
    await Bun.sleep(150);
    expect(phone.status().telegram.paired).toBe(false);
    for (let p = 100; p < 105; p++) tg.msg(wrong(p), p);
    await waitFor(() => phone.status().code !== code, 'new code');
    tg.msg(`/start ${phone.status().code}`);
    await waitFor(() => phone.status().telegram.paired, 'owner paired with the new code');
  });

  test('/model lists and switches the model; pictures and documents reach the model', async () => {
    const tg = fakeTelegram();
    const s = setup();
    const phone = new PhoneService({ db: s.db, studio: s.studio, board: s.board, automations: s.auto, broadcast: () => undefined, fetch, telegramApi: tg.url, pollSeconds: 0,
      models: async () => ['fake', 'other-vision'], sees: (m) => m === 'other-vision' });
    stops.push(() => phone.stop());
    phone.set({ telegram: { on: true, token: 'tok' } });
    tg.msg(phone.status().code);
    await waitFor(() => phone.status().telegram.paired, 'paired');
    tg.msg('/model');
    await waitFor(() => tg.to(42).some((t) => t.includes('2. other-vision')), 'model list');
    // A picture on a model that can't see: it is told, so it can say so.
    tg.msg(undefined, 42, { caption: 'what is this?', photo: [{ file_id: 'photo1', width: 90, height: 90, file_size: 6 }] });
    await waitFor(() => s.ol.requests.some((r) => lastUser(r.messages)?.content.includes('can\'t see pictures')), 'no vision note');
    tg.msg('/model 2');
    await waitFor(() => phone.status().model === 'other-vision', 'switched');
    tg.msg(undefined, 42, { caption: 'and now?', photo: [{ file_id: 'photo1', width: 90, height: 90, file_size: 6 }] });
    await waitFor(() => s.ol.requests.some((r) => r.model === 'other-vision' && !!lastUser(r.messages)?.images?.length), 'picture sent');
    tg.msg(undefined, 42, { caption: 'read this', document: { file_id: 'doc1', file_name: 'list.txt', mime_type: 'text/plain' } });
    await waitFor(() => s.ol.requests.some((r) => lastUser(r.messages)?.content.includes('eggs, flour, basil')), 'document read');
    tg.msg('/model chat');
    await waitFor(() => phone.status().model === '', 'back to the Chat model');
  });
});

describe('0.35.1 phone: Discord servers', () => {
  test('answers in a server when @mentioned, the owner with memory and others without', async () => {
    const posts: { path: string; body: string }[] = [];
    let sock: { send: (s: string) => void } | null = null;
    let intents = 0;
    const server = Bun.serve({
      port: 0, hostname: '127.0.0.1',
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/ws') return srv.upgrade(req) ? undefined : new Response('no', { status: 400 });
        if (url.pathname === '/api/gateway/bot') return Response.json({ url: `ws://127.0.0.1:${srv.port}/ws` });
        posts.push({ path: url.pathname, body: await req.text() });
        return Response.json({ id: 'm1' });
      },
      websocket: {
        open(ws) { sock = ws; ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 60_000 } })); },
        message(ws, m) { const p = JSON.parse(String(m)); if (p.op === 2) { intents = p.d.intents; ws.send(JSON.stringify({ op: 0, s: 1, t: 'READY', d: { user: { id: 'bot1' } } })); } },
      },
    });
    stops.push(() => server.stop(true));
    const s = setup();
    const phone = new PhoneService({ db: s.db, studio: s.studio, board: s.board, automations: s.auto, broadcast: () => undefined, fetch, discordApi: `http://127.0.0.1:${server.port}/api` });
    stops.push(() => phone.stop());
    phone.set({ discord: { on: true, token: 'dc' } });
    await waitFor(() => phone.status().discord.state === 'waiting', 'ready');
    expect(intents & (1 << 9)).toBeTruthy(); // server messages
    let n = 0;
    const send = (content: string, author: string, guild?: string, mentions: string[] = []) => sock!.send(JSON.stringify({ op: 0, s: 2, t: 'MESSAGE_CREATE', d: { id: `x${++n}`, channel_id: guild ? 'general' : `dm-${author}`, content, author: { id: author, username: author }, mentions: mentions.map((id) => ({ id })), ...(guild ? { guild_id: guild } : {}) } }));
    send(phone.status().code, 'owner');
    await waitFor(() => phone.status().discord.paired, 'paired');
    send('hello everyone', 'owner', 'g1'); // not mentioned: ignored
    send('<@bot1> what do you know about me?', 'owner', 'g1', ['bot1']);
    await waitFor(() => posts.some((p) => p.path.endsWith('/general/messages') && p.body.includes('Hi owner.')), 'owner answered in the server');
    expect(all(s.ol.requests.at(-1)!.messages)).toContain('Porto');
    const ownerPost = posts.find((p) => p.body.includes('Hi owner.'))!;
    expect(JSON.parse(ownerPost.body).message_reference.message_id).toBe('x3');
    send('<@bot1> tell me about your owner', 'sam', 'g1', ['bot1']);
    await waitFor(() => posts.some((p) => p.path.endsWith('/general/messages') && p.body.includes('Hi stranger.')), 'stranger answered');
    expect(all(s.ol.requests.at(-1)!.messages)).not.toContain('Porto');
    expect(s.ol.requests.filter((r) => r.messages.some((m) => m.content.includes('hello everyone')))).toHaveLength(0);
  });
});

test('assistantContext: the soul, the default personality and only memories (when memory is on)', () => {
  const s = setup();
  kvApply(s.db, { set: { 'lotus.settings.v1': JSON.stringify({ systemPrompt: SOUL, defaultPersonality: 'p-coach' }) }, remove: [] });
  const a = assistantContext(s.db, 'my dog', { chatId: 'phone:telegram', memory: true });
  expect(a.soul).toContain(SOUL);
  expect(a.soul).toContain('Friendly coach');
  expect(a.memory).toContain('Bolt');
  expect(assistantContext(s.db, 'my dog', { chatId: 'phone:telegram', memory: false }).memory).toBe('');
});
