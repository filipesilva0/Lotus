// 0.34 "Message Lotus from your phone": a Telegram bot and a Discord bot that the person makes for
// themselves (their own bot key), answered by Lotus on this PC. Nothing goes through a Lotus server.
//
// Telegram: the core asks Telegram for new messages (long polling: one request that waits up to 45 s).
// Discord: the core keeps the bot's gateway connection open and answers direct messages.
// Only the paired account is answered: the person sends the pairing code shown in Lotus once.
// Privacy mode pauses both (they reach the internet).
//
// kv lotus.phone.v1 (settings and bot keys; the core writes it and never sends the keys to windows):
//   { telegram: { on, token, chatId?, who? }, discord: { on, token, userId?, channelId?, who? }, code, mode }
// RPC: phone_status · phone_set · phone_unpair · phone_test. Event: { type: 'phone', status }.
//
// Commands: /help · /tasks · /add <task> · /lotus <task for Lotus> · /run <automation> · /automations ·
// a word that starts an automation ("note …") · anything else is a question for Lotus.

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Db } from './db';
import { kvApply, kvGet } from './kv';
import { privacyOn } from './privacy';
import type { BoardService } from './scheduler';
import type { AutomationService } from './automations';
import { phoneText, splitMessage, type PhoneApp, type PhoneLink, type PhoneStatus } from '../../src/tasks/automations';
import type { WireMsg } from './agent/llm';

export const PHONE_KEY = 'lotus.phone.v1';

interface TelegramSaved { on: boolean; token: string; chatId?: number; who?: string }
interface DiscordSaved { on: boolean; token: string; userId?: string; channelId?: string; who?: string }
export interface PhoneSaved { telegram: TelegramSaved; discord: DiscordSaved; code: string; mode: 'chat' | 'tools' }

const newCode = () => String(Math.floor(100000 + Math.random() * 900000));
const msg = (e: unknown) => (e as Error)?.message || String(e);
const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError';
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((ok) => { const t = setTimeout(ok, ms); signal.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });
/** Messages older than this (Lotus was closed) are not answered. */
const TOO_OLD = 60 * 60_000;
const READ_ONLY_TOOLS = ['web.search', 'web.read', 'memory.search', 'task.list', 'routine.list', 'docs.search', 'docs.read'];

export function readPhone(db: Db): PhoneSaved {
  let s: Partial<PhoneSaved> = {};
  try { s = JSON.parse(kvGet(db, PHONE_KEY) || '{}'); } catch { /* defaults */ }
  const t = (s.telegram ?? {}) as Partial<TelegramSaved>, d = (s.discord ?? {}) as Partial<DiscordSaved>;
  return {
    telegram: { on: t.on === true, token: typeof t.token === 'string' ? t.token : '', chatId: typeof t.chatId === 'number' ? t.chatId : undefined, who: t.who },
    discord: { on: d.on === true, token: typeof d.token === 'string' ? d.token : '', userId: typeof d.userId === 'string' ? d.userId : undefined, channelId: typeof d.channelId === 'string' ? d.channelId : undefined, who: d.who },
    code: typeof s.code === 'string' && /^\d{6}$/.test(s.code) ? s.code : newCode(),
    mode: s.mode === 'tools' ? 'tools' : 'chat',
  };
}

/** Is this message the pairing code ("123456", "/start 123456", "code 123456")? */
export const isPairing = (text: string, code: string) => new RegExp(`(^|\\D)${code}(\\D|$)`).test(text.trim()) && text.trim().length < 40;

export const HELP = `Hi, this is Lotus on your PC. Send me a question, or:
/tasks — what is on your board
/add Buy milk — a task for you
/lotus Plan the trip — a task for Lotus to work on
/automations — your automations
/run <name> — run one now
Voice notes work too (Telegram).`;

export interface PhoneDeps {
  db: Db;
  studio: string;
  board: BoardService;
  automations: AutomationService;
  broadcast: (e: Record<string, unknown>) => void;
  fetch: typeof fetch;
  log?: (m: string) => void;
  /** Tests: other addresses for Telegram and Discord. */
  telegramApi?: string;
  discordApi?: string;
  /** Tests: shorter waits. */
  pollSeconds?: number;
}

export class PhoneService {
  private links: Record<PhoneApp, { state: PhoneLink['state']; error?: string; ctrl: AbortController | null }> = {
    telegram: { state: 'off', ctrl: null }, discord: { state: 'off', ctrl: null },
  };
  private history: Record<PhoneApp, WireMsg[]> = { telegram: [], discord: [] };
  private ws: WebSocket | null = null;

  constructor(private o: PhoneDeps) {}

  private get tg() { return (this.o.telegramApi ?? 'https://api.telegram.org').replace(/\/+$/, ''); }
  private get dc() { return (this.o.discordApi ?? 'https://discord.com/api/v10').replace(/\/+$/, ''); }

  private write(s: PhoneSaved) { kvApply(this.o.db, { set: { [PHONE_KEY]: JSON.stringify(s) }, remove: [] }); }

  status(): PhoneStatus {
    const s = readPhone(this.o.db);
    if (!kvGet(this.o.db, PHONE_KEY)) this.write(s); // keep the first pairing code
    const link = (app: PhoneApp, saved: { on: boolean; token: string; who?: string }, paired: boolean): PhoneLink => ({ on: saved.on, hasToken: !!saved.token, paired, who: saved.who, state: this.links[app].state, error: this.links[app].error });
    return { telegram: link('telegram', s.telegram, s.telegram.chatId !== undefined), discord: link('discord', s.discord, !!s.discord.userId), code: s.code, mode: s.mode };
  }

  private changed() { this.o.broadcast({ type: 'phone', status: this.status() }); }
  private setState(app: PhoneApp, state: PhoneLink['state'], error?: string) {
    const l = this.links[app];
    if (l.state === state && l.error === error) return;
    l.state = state; l.error = error;
    this.changed();
  }

  /** Changes settings ({ telegram: { on, token }, discord: {…}, mode }) and restarts what changed. */
  set(p: { telegram?: Partial<Pick<TelegramSaved, 'on' | 'token'>>; discord?: Partial<Pick<DiscordSaved, 'on' | 'token'>>; mode?: 'chat' | 'tools' }): PhoneStatus {
    const s = readPhone(this.o.db);
    for (const app of ['telegram', 'discord'] as const) {
      const q = p[app];
      if (!q) continue;
      const cur = s[app] as TelegramSaved & DiscordSaved;
      const token = typeof q.token === 'string' ? q.token.trim() : undefined;
      if (token !== undefined && token !== cur.token) {
        // A new bot: pair again.
        s[app] = (app === 'telegram' ? { on: cur.on, token } : { on: cur.on, token }) as never;
      }
      if (typeof q.on === 'boolean') s[app].on = q.on;
    }
    if (p.mode === 'chat' || p.mode === 'tools') s.mode = p.mode;
    this.write(s);
    this.apply();
    return this.status();
  }

  unpair(app: PhoneApp): PhoneStatus {
    const s = readPhone(this.o.db);
    s[app] = { on: s[app].on, token: s[app].token } as never;
    s.code = newCode();
    this.write(s);
    this.history[app] = [];
    this.changed();
    return this.status();
  }

  /** Starts or stops each bot to match the settings (and privacy mode). */
  apply() {
    const s = readPhone(this.o.db);
    const privacy = privacyOn(this.o.db);
    this.privacyWas = privacy;
    for (const app of ['telegram', 'discord'] as const) {
      const want = s[app].on && !!s[app].token;
      const l = this.links[app];
      if (l.ctrl) { l.ctrl.abort(); l.ctrl = null; }
      if (app === 'discord' && this.ws) { try { this.ws.close(); } catch { /* closed */ } this.ws = null; }
      if (!want) { this.setState(app, 'off'); continue; }
      if (privacy) { this.setState(app, 'paused', 'Privacy mode is on, so Lotus doesn’t go online.'); continue; }
      const ctrl = new AbortController();
      l.ctrl = ctrl;
      this.setState(app, 'connecting');
      void (app === 'telegram' ? this.telegramLoop(ctrl.signal) : this.discordLoop(ctrl.signal)).catch((e) => this.o.log?.(`phone ${app}: ${msg(e)}`));
    }
  }

  private privacyWas: boolean | null = null;
  /** Settings were saved: if privacy mode changed, the bots pause or go on again. */
  privacyChanged() {
    const now = privacyOn(this.o.db);
    if (this.privacyWas === now) return;
    this.privacyWas = now;
    const s = readPhone(this.o.db);
    if ((s.telegram.on && s.telegram.token) || (s.discord.on && s.discord.token)) this.apply();
  }

  stop() {
    for (const app of ['telegram', 'discord'] as const) { this.links[app].ctrl?.abort(); this.links[app].ctrl = null; }
    if (this.ws) { try { this.ws.close(); } catch { /* closed */ } this.ws = null; }
  }

  // ── answering ─────────────────────────────────────────────────────────────

  /** The reply to one message from the paired phone. */
  async answer(app: PhoneApp, text: string, signal: AbortSignal): Promise<string> {
    const t = text.trim();
    const cmd = /^\/([a-z]+)(?:@\S+)?\s*([\s\S]*)$/i.exec(t);
    const b = this.o.board;
    if (cmd) {
      const [, c, rest] = cmd;
      switch (c.toLowerCase()) {
        case 'start': case 'help': return HELP;
        case 'tasks': {
          const open = b.tasks().filter((x) => x.status !== 'done' && x.status !== 'backlog').sort((x, y) => x.order - y.order);
          if (!open.length) return 'Your board is clear.';
          const col = { todo: 'To do', doing: 'Doing', review: 'Review' } as Record<string, string>;
          return ['todo', 'doing', 'review'].map((st) => { const l = open.filter((x) => x.status === st); return l.length ? `${col[st]}:\n${l.slice(0, 10).map((x) => `• ${x.title}${x.assignee === 'lotus' ? ' (Lotus)' : ''}`).join('\n')}` : ''; }).filter(Boolean).join('\n\n');
        }
        case 'add': case 'lotus': {
          const title = rest.trim().slice(0, 140);
          if (!title) return c === 'add' ? 'Write the task after /add, like: /add Buy milk' : 'Write the task after /lotus, like: /lotus Plan a weekend in Porto';
          const task = b.addTask({ title, status: 'todo', assignee: c.toLowerCase() === 'lotus' ? 'lotus' : 'me' });
          return c.toLowerCase() === 'lotus' ? `Added “${task.title}” for Lotus. It starts when it’s free.` : `Added “${task.title}” to To do.`;
        }
        case 'automations': {
          const list = this.o.automations.list();
          return list.length ? `Your automations:\n${list.map((a) => `• ${a.name}${a.enabled ? '' : ' (off)'}${a.trigger.kind === 'phone' ? ` — send “${a.trigger.word} …”` : ''}`).join('\n')}\n\nRun one with /run <name>.` : 'No automations yet. Make them in Lotus → Tasks → Automations.';
        }
        case 'run': {
          const words = rest.trim();
          if (!words) return 'Write the automation’s name after /run.';
          // "/run Name: some text" or "/run Name"
          const [name, ...more] = words.split(/:\s*/);
          const a = this.o.automations.find(name) ?? this.o.automations.find(words);
          if (!a) return `There is no automation called “${name}”. Send /automations to see them.`;
          const e = this.o.automations.runNow(a.id, more.join(': '), `Phone: /run ${a.name}`);
          return e ?? `Started “${a.name}”.${a.steps.some((s) => s.kind === 'phone') ? ' I’ll send you the result.' : ''}`;
        }
      }
    }
    const auto = this.o.automations.fromPhone(t);
    if (auto) return auto.error ?? `Started “${auto.name}”.`;
    return this.chat(app, t, signal);
  }

  /** A question: one run of the agent in the board's queue, with the last few messages. */
  private chat(app: PhoneApp, text: string, signal: AbortSignal): Promise<string> {
    const b = this.o.board;
    const model = b.chatModel();
    if (!model) return Promise.resolve('No chat model is picked in Lotus yet. Choose one in Chat or Settings → Models.');
    const mode = readPhone(this.o.db).mode;
    const hist = this.history[app];
    return new Promise((ok) => {
      b.enqueueJob(`phone:${app}:${Date.now()}`, `Phone: ${text.slice(0, 40)}`, 0, async (jobSignal) => {
        const stop = () => undefined;
        signal.addEventListener('abort', stop);
        try {
          const system = `You are Lotus, the user's AI assistant on their own PC. They are messaging you from their phone (${app === 'telegram' ? 'Telegram' : 'Discord'}), so keep answers short and plain: no tables, short lines, at most a few paragraphs. Today is ${new Date().toString()}.${mode === 'tools' ? ' You can use your tools; anything risky waits for them to press Allow on the PC.' : ' You can search the web and look at their tasks and memory, but you cannot change anything on the PC from here.'}`;
          const r = await b.runAgent({ model, source: 'phone', ref: app, memoryOn: true, web: true, ...(mode === 'tools' ? {} : { only: READ_ONLY_TOOLS }), prompt: text.slice(0, 400),
            messages: [{ role: 'system', content: system }, ...hist.slice(-12), { role: 'user', content: text }], options: { temperature: 0.5, numPredict: 1200 } }, jobSignal);
          const reply = r.content.trim() || 'I had no answer for that.';
          hist.push({ role: 'user', content: text }, { role: 'assistant', content: reply });
          if (hist.length > 16) hist.splice(0, hist.length - 16);
          ok(reply);
        } catch (e) {
          ok(isAbort(e) ? 'Stopped.' : `Sorry, that didn’t work: ${msg(e)}`);
        } finally { signal.removeEventListener('abort', stop); }
      });
    });
  }

  // ── sending (the "Send to my phone" step) ─────────────────────────────────

  /** Sends to every paired bot that is on. Returns a problem, or null when at least one got it. */
  async send(text: string, file?: string): Promise<string | null> {
    const s = readPhone(this.o.db);
    if (privacyOn(this.o.db)) return 'Privacy mode is on, so Lotus can’t message your phone.';
    const plain = phoneText(text);
    const errors: string[] = [];
    let sent = 0;
    if (s.telegram.on && s.telegram.token && s.telegram.chatId !== undefined) {
      try { await this.tgSend(s.telegram.token, s.telegram.chatId, plain); if (file) await this.tgFile(s.telegram.token, s.telegram.chatId, file).catch((e) => errors.push(`Telegram file: ${msg(e)}`)); sent++; }
      catch (e) { errors.push(`Telegram: ${msg(e)}`); }
    }
    if (s.discord.on && s.discord.token && s.discord.userId) {
      try { const ch = await this.dmChannel(s); await this.dcSend(s.discord.token, ch, plain, file); sent++; }
      catch (e) { errors.push(`Discord: ${msg(e)}`); }
    }
    if (sent) return null;
    return errors.join(' · ') || 'No phone is set up yet. Pair Telegram or Discord in Tasks → Phone.';
  }

  async test(): Promise<string | null> { return this.send('Lotus here: your phone is connected.'); }

  // ── Telegram ──────────────────────────────────────────────────────────────

  private async tgCall<T>(token: string, method: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const r = await this.o.fetch(`${this.tg}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}), signal });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string; error_code?: number };
    if (!j.ok) throw Object.assign(new Error(j.error_code === 401 || j.error_code === 404 ? 'The bot key isn’t right. Copy it again from @BotFather.' : j.description || `Telegram said ${r.status}`), { code: j.error_code });
    return j.result as T;
  }

  private async tgSend(token: string, chatId: number, text: string) {
    for (const part of splitMessage(text, 4000)) await this.tgCall(token, 'sendMessage', { chat_id: chatId, text: part, disable_web_page_preview: true });
  }

  private async tgFile(token: string, chatId: number, file: string) {
    if (statSync(file).size > 45 * 1024 ** 2) throw new Error('the file is over 45 MB');
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('document', new Blob([readFileSync(file)]), basename(file));
    const r = await this.o.fetch(`${this.tg}/bot${token}/sendDocument`, { method: 'POST', body: form });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!j.ok) throw new Error(j.description || `Telegram said ${r.status}`);
  }

  private async telegramLoop(signal: AbortSignal) {
    let offset = 0;
    let failures = 0;
    while (!signal.aborted) {
      const s = readPhone(this.o.db);
      try {
        const updates = await this.tgCall<{ update_id: number; message?: TgMessage }[]>(s.telegram.token, 'getUpdates', { offset, timeout: this.o.pollSeconds ?? 45, allowed_updates: ['message'] }, signal);
        failures = 0;
        this.setState('telegram', s.telegram.chatId === undefined ? 'waiting' : 'ready');
        for (const u of updates) {
          offset = Math.max(offset, u.update_id + 1);
          if (u.message) await this.tgMessage(u.message, signal).catch((e) => this.o.log?.(`phone telegram: ${msg(e)}`));
        }
      } catch (e) {
        if (signal.aborted || isAbort(e)) return;
        const code = (e as { code?: number }).code;
        if (code === 401 || code === 404) { this.setState('telegram', 'error', msg(e)); return; }
        failures++;
        this.setState('telegram', 'error', failures > 2 ? `Can’t reach Telegram: ${msg(e)}. Lotus keeps trying.` : undefined);
        await sleep(Math.min(60_000, 2000 * failures), signal);
      }
    }
  }

  private async tgMessage(m: TgMessage, signal: AbortSignal) {
    const s = readPhone(this.o.db);
    const token = s.telegram.token;
    if (!m.chat || m.chat.type !== 'private') return;
    if (m.date && Date.now() - m.date * 1000 > TOO_OLD) return;
    const text = (m.text ?? m.caption ?? '').trim();
    if (s.telegram.chatId === undefined) {
      if (isPairing(text, s.code)) {
        const who = m.from?.username ? `@${m.from.username}` : m.from?.first_name ?? 'you';
        this.write({ ...s, telegram: { ...s.telegram, chatId: m.chat.id, who } });
        this.setState('telegram', 'ready');
        this.changed();
        await this.tgSend(token, m.chat.id, `Paired with Lotus. ${HELP}`);
      } else await this.tgSend(token, m.chat.id, 'Send the 6-digit pairing code shown in Lotus (Tasks → Phone) to connect.');
      return;
    }
    if (m.chat.id !== s.telegram.chatId) return; // only the paired person
    let ask = text;
    const voice = m.voice ?? m.audio;
    if (!ask && voice) {
      try { ask = await this.tgVoice(token, voice.file_id, signal); }
      catch (e) { await this.tgSend(token, m.chat.id, `I couldn’t listen to that: ${msg(e)}`); return; }
      if (!ask) { await this.tgSend(token, m.chat.id, 'I couldn’t hear anything in that voice note.'); return; }
      await this.tgSend(token, m.chat.id, `🎙 “${ask.slice(0, 300)}”`);
    }
    if (!ask) return;
    void this.tgCall(token, 'sendChatAction', { chat_id: m.chat.id, action: 'typing' }).catch(() => undefined);
    const reply = await this.answer('telegram', ask, signal);
    await this.tgSend(token, m.chat.id, phoneText(reply));
  }

  private async tgVoice(token: string, fileId: string, signal: AbortSignal): Promise<string> {
    const f = await this.tgCall<{ file_path?: string; file_size?: number }>(token, 'getFile', { file_id: fileId }, signal);
    if (!f.file_path) throw new Error('Telegram didn’t send the recording.');
    if ((f.file_size ?? 0) > 20 * 1024 ** 2) throw new Error('the recording is too long');
    const r = await this.o.fetch(`${this.tg}/file/bot${token}/${f.file_path}`, { signal });
    if (!r.ok) throw new Error(`Telegram said ${r.status}`);
    const dir = join(this.o.studio, 'Automations', '.work');
    mkdirSync(dir, { recursive: true });
    const p = join(dir, `voice-${Date.now()}${/\.[a-z0-9]{2,4}$/i.exec(f.file_path)?.[0] ?? '.oga'}`);
    writeFileSync(p, new Uint8Array(await r.arrayBuffer()));
    try { return (await this.o.automations.transcribe(p, signal)).trim(); } finally { rmSync(p, { force: true }); }
  }

  // ── Discord ───────────────────────────────────────────────────────────────

  private async dcCall<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
    const r = await this.o.fetch(`${this.dc}${path}`, { ...init, headers: { authorization: `Bot ${token}`, ...(init.body && typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}), ...(init.headers as Record<string, string> ?? {}) } });
    const j = (await r.json().catch(() => ({}))) as T & { message?: string };
    if (!r.ok) throw Object.assign(new Error(r.status === 401 ? 'The bot token isn’t right. Copy it again from the Discord Developer Portal (Bot → Reset Token).' : j.message || `Discord said ${r.status}`), { code: r.status });
    return j;
  }

  private async dcSend(token: string, channel: string, text: string, file?: string) {
    const parts = splitMessage(text, 1900);
    for (let i = 0; i < parts.length; i++) {
      const last = i === parts.length - 1;
      if (last && file && statSync(file).size <= 8 * 1024 ** 2) {
        const form = new FormData();
        form.append('payload_json', JSON.stringify({ content: parts[i] }));
        form.append('files[0]', new Blob([readFileSync(file)]), basename(file));
        await this.dcCall(token, `/channels/${channel}/messages`, { method: 'POST', body: form });
      } else await this.dcCall(token, `/channels/${channel}/messages`, { method: 'POST', body: JSON.stringify({ content: parts[i] }) });
    }
  }

  private async dmChannel(s: PhoneSaved): Promise<string> {
    if (s.discord.channelId) return s.discord.channelId;
    const ch = await this.dcCall<{ id: string }>(s.discord.token, '/users/@me/channels', { method: 'POST', body: JSON.stringify({ recipient_id: s.discord.userId }) });
    this.write({ ...readPhone(this.o.db), discord: { ...s.discord, channelId: ch.id } });
    return ch.id;
  }

  private async discordLoop(signal: AbortSignal) {
    let failures = 0;
    while (!signal.aborted) {
      const token = readPhone(this.o.db).discord.token;
      try {
        const g = await this.dcCall<{ url: string }>(token, '/gateway/bot');
        await this.gateway(`${g.url}?v=10&encoding=json`, token, signal);
        failures = 0;
      } catch (e) {
        if (signal.aborted) return;
        const code = (e as { code?: number }).code;
        if (code === 401 || code === 4004) { this.setState('discord', 'error', msg(e)); return; }
        failures++;
        this.setState('discord', 'error', failures > 2 ? `Can’t reach Discord: ${msg(e)}. Lotus keeps trying.` : undefined);
      }
      await sleep(Math.min(60_000, 1500 * (failures + 1)), signal);
    }
  }

  /** One gateway connection; resolves when it closes. */
  private gateway(url: string, token: string, signal: AbortSignal): Promise<void> {
    return new Promise((done, fail) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      let beat: ReturnType<typeof setInterval> | null = null;
      let seq: number | null = null;
      const end = () => { if (beat) clearInterval(beat); beat = null; };
      signal.addEventListener('abort', () => { try { ws.close(); } catch { /* closed */ } }, { once: true });
      ws.onmessage = (ev) => {
        let p: { op: number; d?: any; s?: number | null; t?: string | null }; // eslint-disable-line @typescript-eslint/no-explicit-any
        try { p = JSON.parse(String(ev.data)); } catch { return; }
        if (typeof p.s === 'number') seq = p.s;
        if (p.op === 10) {
          const every = Number(p.d?.heartbeat_interval) || 41_250;
          end();
          beat = setInterval(() => { try { ws.send(JSON.stringify({ op: 1, d: seq })); } catch { /* closed */ } }, every);
          (beat as { unref?: () => void }).unref?.();
          // Direct messages and their words (the bot's own DMs need no special permission).
          ws.send(JSON.stringify({ op: 2, d: { token, intents: (1 << 12) | (1 << 15), properties: { os: process.platform, browser: 'lotus', device: 'lotus' } } }));
        } else if (p.op === 1) ws.send(JSON.stringify({ op: 1, d: seq }));
        else if (p.op === 7 || p.op === 9) { try { ws.close(); } catch { /* closed */ } }
        else if (p.op === 0 && p.t === 'READY') this.setState('discord', readPhone(this.o.db).discord.userId ? 'ready' : 'waiting');
        else if (p.op === 0 && p.t === 'MESSAGE_CREATE') void this.dcMessage(p.d, signal).catch((e) => this.o.log?.(`phone discord: ${msg(e)}`));
      };
      ws.onclose = (ev) => {
        end();
        if (this.ws === ws) this.ws = null;
        if (ev.code === 4004) fail(Object.assign(new Error('The bot token isn’t right. Copy it again from the Discord Developer Portal (Bot → Reset Token).'), { code: 4004 }));
        else if (ev.code === 4014) fail(Object.assign(new Error('Turn on “Message Content Intent” for your bot in the Discord Developer Portal (Bot page), then switch Discord off and on here.'), { code: 4004 }));
        else done();
      };
      ws.onerror = () => { /* onclose follows */ };
    });
  }

  private async dcMessage(d: DcMessage, signal: AbortSignal) {
    if (!d || d.guild_id || !d.author || d.author.bot) return; // direct messages from people only
    const s = readPhone(this.o.db);
    const token = s.discord.token;
    const text = String(d.content ?? '').trim();
    if (!s.discord.userId) {
      if (isPairing(text, s.code)) {
        this.write({ ...s, discord: { ...s.discord, userId: d.author.id, channelId: d.channel_id, who: d.author.global_name ?? d.author.username } });
        this.setState('discord', 'ready');
        this.changed();
        await this.dcSend(token, d.channel_id, `Paired with Lotus. ${HELP.replace(/\nVoice notes work too \(Telegram\)\./, '')}`);
      } else await this.dcSend(token, d.channel_id, 'Send the 6-digit pairing code shown in Lotus (Tasks → Phone) to connect.');
      return;
    }
    if (d.author.id !== s.discord.userId || !text) return;
    void this.dcCall(token, `/channels/${d.channel_id}/typing`, { method: 'POST' }).catch(() => undefined);
    const reply = await this.answer('discord', text, signal);
    await this.dcSend(token, d.channel_id, phoneText(reply));
  }
}

interface TgMessage { message_id: number; date?: number; text?: string; caption?: string; chat: { id: number; type: string }; from?: { id: number; username?: string; first_name?: string }; voice?: { file_id: string }; audio?: { file_id: string } }
interface DcMessage { id: string; channel_id: string; guild_id?: string; content?: string; author?: { id: string; username: string; global_name?: string; bot?: boolean } }

/** Phone RPC methods (server.ts). */
export async function phoneRpc(p: PhoneService, method: string, a: Record<string, unknown>): Promise<{ found: boolean; value?: unknown }> {
  switch (method) {
    case 'phone_status': return { found: true, value: p.status() };
    case 'phone_set': return { found: true, value: p.set(a as Parameters<PhoneService['set']>[0]) };
    case 'phone_unpair': return { found: true, value: p.unpair(a.app === 'discord' ? 'discord' : 'telegram') };
    case 'phone_test': { const e = await p.test(); return { found: true, value: e ? { error: e } : { ok: true } }; }
    default: return { found: false };
  }
}
