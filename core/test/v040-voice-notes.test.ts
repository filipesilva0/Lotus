import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeVoiceNote, speakableAnswer, voiceNoteArgs, waveformOf, wavSamples } from '../src/voiceNote';
import { readPhone } from '../src/phone';
import { openDb } from '../src/db';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'lotus-v040-')); dirs.push(d); return d; };
afterAll(() => dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }));

/** A mono 16-bit WAV: a quiet second, then a loud one. */
function wav(rate = 16000): Uint8Array {
  const n = rate * 2;
  const b = new Uint8Array(44 + n * 2);
  const v = new DataView(b.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => { b[o + i] = c.charCodeAt(0); });
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(Math.sin(i / 8) * (i < rate ? 1000 : 30000)), true);
  return b;
}

describe('0.40: voice notes from the phone', () => {
  test('a WAV is read and its waveform shows the loud part', () => {
    const { samples, rate } = wavSamples(wav());
    expect(rate).toBe(16000);
    expect(samples.length).toBe(32000);
    const wf = Buffer.from(waveformOf(samples), 'base64');
    expect(wf.length).toBe(256);
    expect(Math.max(...wf.subarray(0, 128))).toBeLessThan(20);
    expect(Math.min(...wf.subarray(130))).toBeGreaterThan(200);
  });
  test('what is said leaves out links, code and markdown, and stops at a sentence', () => {
    expect(speakableAnswer('**Done!** See [the doc](https://x.y) or https://a.b/c\n```js\nx()\n```\n- one\n- two')).toBe('Done! See the doc or one two');
    const long = 'This is a sentence. '.repeat(100);
    const s = speakableAnswer(long, 200);
    expect(s.length).toBeLessThanOrEqual(200);
    expect(s.endsWith('.')).toBe(true);
  });
  test('FFmpeg makes a mono Opus voice note', () => {
    const a = voiceNoteArgs('in.wav', 'out.ogg');
    expect(a).toContain('libopus');
    expect(a.slice(a.indexOf('-ac'), a.indexOf('-ac') + 2)).toEqual(['-ac', '1']);
    expect(a.at(-1)).toBe('out.ogg');
  });
  test('the voice note is spoken, converted and measured; no FFmpeg means no note', async () => {
    const d = tmp();
    const said: string[] = [];
    const deps = {
      speak: async (t: string) => { said.push(t); const p = join(d, `s${said.length}.wav`); writeFileSync(p, wav()); return p; },
      ffmpeg: () => '/usr/bin/ffmpeg',
      run: async (_exe: string, args: string[]) => { writeFileSync(args.at(-1)!, new Uint8Array([1, 2, 3])); },
    };
    const n = await makeVoiceNote(deps, 'Your meeting is at **3 pm**.', new AbortController().signal);
    expect(said).toEqual(['Your meeting is at 3 pm.']);
    expect(n!.file.endsWith('.ogg')).toBe(true);
    expect(n!.duration).toBe(2);
    expect(existsSync(join(d, 's1.wav'))).toBe(false); // the WAV is cleaned up
    expect(await makeVoiceNote({ ...deps, ffmpeg: () => null }, 'Hi', new AbortController().signal)).toBeNull();
  });
  test('spoken replies default to "when I send a voice note"', () => {
    const db = openDb(tmp());
    expect(readPhone(db).voice).toBe('auto');
    db.sql.close();
  });
});

// ── A Telegram round trip ──────────────────────────────────────────────────────
import { kvApply } from '../src/kv';
import { AgentService } from '../src/agent/service';
import { BoardService } from '../src/scheduler';
import { AutomationService } from '../src/automations';
import { PhoneService } from '../src/phone';
import { fakeOllama } from './fakes';

const stops: (() => void)[] = [];
afterAll(() => stops.forEach((s) => { try { s(); } catch { /* stopped */ } }));
const waitFor = async (fn: () => boolean, what: string) => { for (let i = 0; i < 400; i++) { if (fn()) return; await Bun.sleep(15); } throw new Error(`timed out: ${what}`); };

function telegram() {
  const queue: unknown[] = [];
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  let id = 1;
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch(req) {
      const m = /^\/bot([^/]+)\/(\w+)$/.exec(new URL(req.url).pathname);
      if (!m) return new Response('no', { status: 404 });
      const ct = req.headers.get('content-type') ?? '';
      const body = ct.includes('json') ? await req.json() as Record<string, unknown> : ct.includes('multipart') ? Object.fromEntries([...(await req.formData()).entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `file:${(v as File).name}:${(v as File).size}`])) : {};
      if (m[2] === 'deleteWebhook') return Response.json({ ok: true, result: true });
      if (m[2] === 'getMe') return Response.json({ ok: true, result: { id: 777, username: 'MiaBot' } });
      if (m[2] === 'getUpdates') { if (!queue.length) await Bun.sleep(30); return Response.json({ ok: true, result: queue.splice(0).map((msg) => ({ update_id: id++, message: msg })) }); }
      sent.push({ method: m[2], body });
      return Response.json({ ok: true, result: {} });
    },
  });
  stops.push(() => server.stop(true));
  const msg = (text: string, from = 42) => queue.push({ message_id: id++, date: Math.floor(Date.now() / 1000), text, chat: { id: from, type: 'private' }, from: { id: from, first_name: from === 42 ? 'Filipe' : 'Sam' } });
  return { url: `http://127.0.0.1:${server.port}`, msg, sent };
}

describe('0.40: Telegram answers with a voice note', () => {
  test('always: the owner gets the text and a voice note; other people only text; off: none', async () => {
    const ol = fakeOllama(() => ({ content: 'It is **sunny** today.' }));
    stops.push(ol.stop);
    const db = openDb(tmp());
    stops.push(() => db.sql.close());
    kvApply(db, { set: { 'lotus.settings.v1': JSON.stringify({ llmBackend: 'ollama', selectedModel: 'fake', agentTools: false }), 'lotus.engineUrls.v1': JSON.stringify({ ollama: ol.url }) }, remove: [] });
    const studio = tmp();
    const agent = new AgentService({ db, studio, broadcast: () => undefined });
    const board = new BoardService({ db, agent, broadcast: () => undefined });
    agent.board = board; stops.push(() => board.stop());
    const auto = new AutomationService({ db, studio, board, agent, broadcast: () => undefined });
    stops.push(() => auto.stopAll());
    const tg = telegram();
    const spoken: string[] = [];
    const phone = new PhoneService({ db, studio, board, automations: auto, broadcast: () => undefined, fetch, telegramApi: tg.url, pollSeconds: 0,
      voiceNote: async (text) => { spoken.push(text); const f = join(studio, `v${spoken.length}.ogg`); writeFileSync(f, new Uint8Array([1, 2, 3, 4])); return { file: f, duration: 2.4, waveform: 'AA==' }; } });
    stops.push(() => phone.stop());
    phone.set({ telegram: { on: true, token: 'tok' }, voice: 'always' });
    tg.msg(`/start ${phone.status().code}`);
    await waitFor(() => phone.status().telegram.paired, 'paired');
    expect(phone.status().voice).toBe('always');

    tg.msg('How is the weather?');
    await waitFor(() => tg.sent.some((s) => s.method === 'sendVoice'), 'voice note sent');
    const v = tg.sent.find((s) => s.method === 'sendVoice')!;
    expect(v.body.chat_id).toBe('42');
    expect(v.body.duration).toBe('2');
    expect(String(v.body.voice)).toMatch(/^file:voice\.ogg:4$/);
    expect(spoken[0]).toContain('sunny');
    expect(tg.sent.findIndex((s) => s.method === 'sendMessage' && String(s.body.text).includes('sunny'))).toBeLessThan(tg.sent.indexOf(v));
    expect(existsSync(join(studio, 'v1.ogg'))).toBe(false); // sent, then cleaned up

    // Someone else: text only.
    tg.msg('Hi there', 99);
    await waitFor(() => tg.sent.some((s) => s.method === 'sendMessage' && s.body.chat_id === 99), 'guest answered');
    await Bun.sleep(100);
    expect(tg.sent.filter((s) => s.method === 'sendVoice').length).toBe(1);

    // Auto (the default): a typed message gets text only.
    phone.set({ voice: 'auto' });
    tg.msg('And tomorrow?');
    await waitFor(() => tg.sent.filter((s) => s.method === 'sendMessage' && s.body.chat_id === 42).length >= 3, 'answered again');
    await Bun.sleep(100);
    expect(tg.sent.filter((s) => s.method === 'sendVoice').length).toBe(1);
  });
});
