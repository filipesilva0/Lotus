// ZONOS3-Mini (0.43): Zyphra's multilingual voice model with voice cloning (code MIT, weights Apache-2.0,
// https://github.com/Zyphra/ZONOS3-Mini). Lotus runs Zyphra's own C++/ggml server (zonos3-server),
// which Lotus builds for Windows (.github/workflows/build-zonos3.yml) and installs as the `zonos`
// engine, with the model's GGUF files in Models/voice/zonos3-mini (library.ts `zonos3-mini`).
//
// The server starts when a ZONOS3 voice first speaks and stops after a few idle minutes, so it doesn't
// hold the graphics card while the chat or image models need it.
//
// API (servers/api/openapi.json at commit aaa1a98):
//   GET  /v2/health               → 200 when the model is loaded
//   GET  /v2/speakers             → { speakers: [{ id, label, is_default, … }] }   the default voices
//   POST /v2/generate { text, stream: false, format: 'wav', language, seed, speaker_embedding_id
//        | speaker_audio_base64, speaker_mode, condition_values }               → 16-bit WAV
//   Errors are { detail } (400) or { detail: [{ loc, msg }] } (422).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Subprocess } from 'bun';
import { freePort } from './manager';
import type { FetchFn } from './files';
import { ZONOS_VOICE_FILES, zonosVoiceLang } from '../../../src/voice/zonosVoices';

export const ZONOS_MODEL_ID = 'zonos3-mini';
/** How long an unused server keeps the model loaded. */
export const ZONOS_IDLE_MS = 5 * 60_000;

/** Lotus's language codes → ZONOS3's (languages.json "server"). Portuguese is Brazilian Portuguese. */
const LANG: Record<string, string> = {
  en: 'en_us', 'en-us': 'en_us', 'en-gb': 'en_gb', fr: 'fr_fr', de: 'de', es: 'es', it: 'it', pt: 'pt_br', 'pt-br': 'pt_br', 'pt-pt': 'pt_br',
  ja: 'ja', zh: 'cmn', ko: 'ko', ar: 'ar', bn: 'bn', bg: 'bg', cs: 'cs', da: 'da', nl: 'nl', fi: 'fi', ka: 'ka', el: 'el', he: 'he',
  hi: 'hi', hu: 'hu', id: 'id', ms: 'ms', nb: 'nb', no: 'nb', fa: 'fa', pl: 'pl', ro: 'ro', ru: 'ru', sk: 'sk', sv: 'sv', sw: 'sw',
  ta: 'ta', te: 'te', th: 'th', tr: 'tr', uk: 'uk', ur: 'ur', vi: 'vi', ca: 'ca', hr: 'hr', et: 'et', lt: 'lt', lv: 'lv', sl: 'sl', sr: 'sr',
};
/** The languages Lotus offers for ZONOS3 voices (a subset ZONOS3 names in its registry). */
export const ZONOS_LANGS = ['en', 'pt', 'es', 'fr', 'de', 'it', 'nl', 'pl', 'ru', 'uk', 'tr', 'ar', 'hi', 'ja', 'ko', 'zh', 'sv', 'da', 'fi', 'cs', 'el', 'ro', 'hu', 'vi', 'th', 'id'];

/** ZONOS3's code for a Lotus language ("pt", "en-GB", "Portuguese"…); US English when unknown. */
export function zonosLang(lang?: string): string {
  const l = (lang ?? '').trim().toLowerCase().replace('_', '-');
  if (!l) return 'en_us';
  if (LANG[l]) return LANG[l];
  const names: Record<string, string> = { english: 'en', portuguese: 'pt', spanish: 'es', french: 'fr', german: 'de', italian: 'it', dutch: 'nl', japanese: 'ja', chinese: 'zh', korean: 'ko', russian: 'ru' };
  if (names[l]) return LANG[names[l]];
  return LANG[l.slice(0, 2)] ?? 'en_us';
}

/** The server's id for a default voice: `default_<sha1(path relative to the voices folder)[:16]>` (servers/ggml README). */
export function zonosSpeakerId(relPath: string): string {
  const h = new Bun.CryptoHasher('sha1');
  h.update(relPath.replace(/\\/g, '/'));
  return `default_${h.digest('hex').slice(0, 16)}`;
}

/**
 * The speaker id the running server gave a default voice: matched by the file it came from (its
 * `original_name`, or the label the server made from it), else the id the README's rule gives.
 */
export function pickSpeakerId(list: { id: string; label?: string; original_name?: string | null; is_default?: boolean }[], file: string): string {
  const stem = file.split('/').pop()!.replace(/\.[a-z0-9]+$/i, '').toLowerCase();
  const hit = list.find((s) => [s.original_name, s.label].some((n) => typeof n === 'string' && n.toLowerCase().replace(/\.[a-z0-9]+$/i, '').endsWith(stem)));
  return hit?.id ?? zonosSpeakerId(file);
}

/** A plain reason from the server's log or error body. */
export function zonosFailure(text: string): string {
  if (/out of memory|cudaMalloc failed|CUDA error: out of memory|ggml_backend_cuda_buffer_type_alloc_buffer/i.test(text)) return 'The graphics card ran out of memory. Close programs that use it (or unload the chat model in Settings → Models) and try again.';
  if (/refused|re-?download|reconvert/i.test(text) && /gguf/i.test(text)) return 'Its model files are from another version. Remove ZONOS3-Mini in Settings → Models and download it again.';
  if (/No such file|cannot open|failed to open|not found/i.test(text) && /gguf/i.test(text)) return 'Its model files are missing. Remove ZONOS3-Mini in Settings → Models and download it again.';
  if (/address already in use|bind/i.test(text)) return 'Another program is using its port. Restart Lotus and try again.';
  if (/ffmpeg/i.test(text)) return 'It needs FFmpeg to read that recording. Install FFmpeg in Settings → Models (Lotus Engines).';
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /error|failed|refused|invalid|exceeds/i.test(l));
  return lines.slice(-2).join(' ').slice(0, 300);
}

/** The body for POST /v2/generate. */
export function zonosRequest(o: { text: string; language?: string; speakerId?: string; referenceB64?: string; referenceName?: string; speed?: number; seed?: number }): Record<string, unknown> {
  const body: Record<string, unknown> = {
    text: o.text, stream: false, format: 'wav', language: zonosLang(o.language),
    seed: o.seed ?? Math.floor(Math.random() * 2 ** 31),
  };
  if (o.referenceB64) { body.speaker_audio_base64 = o.referenceB64; body.speaker_audio_name = o.referenceName ?? 'voice.wav'; body.speaker_mode = 'embedding'; }
  else if (o.speakerId) body.speaker_embedding_id = o.speakerId;
  // Speaking rate is a condition in UTF-8 bytes a second; ~14 is an everyday pace. Only set when changed.
  const speed = o.speed ?? 1;
  if (Math.abs(speed - 1) > 0.04) body.condition_values = { speaking_rate: Math.round(14 * Math.max(0.5, Math.min(2, speed)) * 10) / 10 };
  return body;
}

export class Zonos {
  private proc: Subprocess | null = null;
  private port = 0;
  private starting: Promise<void> | null = null;
  private key = '';
  private log = '';
  private idle: ReturnType<typeof setTimeout> | null = null;
  private busy = 0;

  constructor(private d: { logDir: string; log?: (s: string) => void; fetch?: FetchFn; spawn?: typeof Bun.spawn; idleMs?: number }) {}

  private f() { return this.d.fetch ?? fetch; }
  private url() { return `http://127.0.0.1:${this.port}`; }
  get running() { return !!this.proc; }

  private async healthy(): Promise<boolean> {
    if (!this.port) return false;
    try { const r = await this.f()(`${this.url()}/v2/health`, { signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; }
  }

  private saveLog() { try { mkdirSync(this.d.logDir, { recursive: true }); writeFileSync(join(this.d.logDir, 'server.log'), this.log); } catch { /* best effort */ } }

  /**
   * Starts zonos3-server with the model folder's backbone (and whatever companions sit next to it:
   * decoder, speaker encoder, steering) on the graphics card when the build has CUDA, and waits for it.
   */
  async start(o: { exe: string; modelDir: string; gpu: boolean; ffmpeg?: string | null }): Promise<void> {
    const backbone = join(o.modelDir, 'backbone-ptq.gguf');
    const key = `${o.exe}|${o.modelDir}|${o.gpu}`;
    if (this.proc && this.key === key && await this.healthy()) return;
    if (this.starting) return this.starting;
    if (this.proc) this.stop();
    if (!existsSync(o.exe)) throw new Error('The ZONOS3 engine isn\'t installed. Install it in Settings → Models (Lotus Engines).');
    if (!existsSync(backbone)) throw new Error('ZONOS3-Mini isn\'t downloaded yet. Get it in Settings → Models (Voice).');
    this.key = key;
    this.starting = (async () => {
      const port = await freePort();
      const voices = join(o.modelDir, 'voices');
      const args = [o.exe, backbone, '--host', '127.0.0.1', '--port', String(port), o.gpu ? '--gpu' : '--cpu', ...(existsSync(voices) ? ['--tts-default-voices-dir', voices] : [])];
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
      if (o.ffmpeg) env.ZONOS3_FFMPEG = o.ffmpeg;
      this.log = '';
      const spawn = this.d.spawn ?? Bun.spawn;
      const proc = spawn(args, { cwd: dirname(o.exe), env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', windowsHide: true });
      this.proc = proc; this.port = port;
      const keep = async (st: ReadableStream | null) => { if (!st) return; const r = st.getReader(); const dec = new TextDecoder(); for (;;) { const { done, value } = await r.read(); if (done) break; this.log = (this.log + dec.decode(value, { stream: true })).slice(-12000); } };
      void keep(proc.stdout as ReadableStream); void keep(proc.stderr as ReadableStream);
      let exited = false; void proc.exited.then(() => { exited = true; if (this.proc === proc) { this.proc = null; this.port = 0; } });
      const until = Date.now() + 180_000;
      while (Date.now() < until) {
        if (exited) {
          await Bun.sleep(200);
          this.saveLog();
          const why = zonosFailure(this.log);
          throw new Error(`ZONOS3 stopped while starting${why ? `: ${why}` : '.'} Its log is in ${join(this.d.logDir, 'server.log')}.`);
        }
        if (await this.healthy()) { this.d.log?.(`ZONOS3 listening on ${port}`); return; }
        await Bun.sleep(500);
      }
      this.saveLog();
      this.stop();
      throw new Error(`ZONOS3 took more than three minutes to start. Its log is in ${join(this.d.logDir, 'server.log')}.`);
    })().finally(() => { this.starting = null; });
    return this.starting;
  }

  private speakers: { id: string; label?: string; original_name?: string | null }[] | null = null;
  /** The running server's id for a default voice (its list is read once per start). */
  private async speakerId(file: string): Promise<string> {
    if (!this.speakers) {
      try {
        const r = await this.f()(`${this.url()}/v2/speakers`, { signal: AbortSignal.timeout(10_000) });
        const j = (await r.json()) as { speakers?: { id: string; label?: string; original_name?: string | null }[] };
        this.speakers = Array.isArray(j.speakers) ? j.speakers : [];
      } catch { this.speakers = []; }
    }
    return pickSpeakerId(this.speakers, file);
  }

  stop() {
    this.speakers = null;
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    try { this.proc?.kill(); } catch { /* gone */ }
    this.proc = null; this.port = 0; this.key = '';
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => { if (!this.busy) { this.d.log?.('ZONOS3 idle, stopping'); this.stop(); } else this.touch(); }, this.d.idleMs ?? ZONOS_IDLE_MS);
  }

  /** Speaks `text` with a default voice or in the voice of a recording; returns WAV bytes. */
  async speak(start: { exe: string; modelDir: string; gpu: boolean; ffmpeg?: string | null }, o: { text: string; language?: string; /** A default voice (its place in ZONOS_VOICE_FILES). */ speaker?: number; /** A recording to copy the voice of. */ reference?: string; speed?: number; signal?: AbortSignal }): Promise<Uint8Array> {
    this.busy++;
    try {
      await this.start(start);
      let referenceB64: string | undefined;
      if (o.reference) {
        if (!existsSync(o.reference)) throw new Error('This voice\'s recording is missing. Record it again in Voice → Voices.');
        // The server reads every recording (WAV too) through FFmpeg; without it the request fails with a
        // vague "could not decode" (seen on the real build, 7 Dec 2026).
        if (!start.ffmpeg) throw new Error(zonosFailure('ffmpeg'));
        referenceB64 = Buffer.from(readFileSync(o.reference)).toString('base64');
      }
      const file = !referenceB64 ? ZONOS_VOICE_FILES[Math.max(0, Math.min(ZONOS_VOICE_FILES.length - 1, o.speaker ?? 0))] : undefined;
      const speakerId = file ? await this.speakerId(file) : undefined;
      // A default voice speaks its own language unless told otherwise; a copied voice the text's.
      const language = o.language || (file ? zonosVoiceLang(file) : undefined);
      const body = zonosRequest({ text: o.text, language, speakerId, referenceB64, referenceName: o.reference ? basename(o.reference) : undefined, speed: o.speed });
      const r = await this.f()(`${this.url()}/v2/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: o.signal ?? AbortSignal.timeout(300_000) });
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (!r.ok || bytes[0] === 0x7b /* { */) {
        let msg = '';
        try {
          const j = JSON.parse(new TextDecoder().decode(bytes)) as { detail?: string | { msg?: string }[] };
          msg = typeof j.detail === 'string' ? j.detail : Array.isArray(j.detail) ? j.detail.map((x) => x.msg).filter(Boolean).join('; ') : '';
        } catch { /* not JSON */ }
        this.saveLog();
        const why = zonosFailure(`${msg}\n${this.log.slice(-3000)}`);
        throw new Error(`ZONOS3 couldn't speak that${msg ? `: ${msg}` : why ? `: ${why}` : ` (HTTP ${r.status})`}.`);
      }
      return bytes;
    } finally {
      this.busy--;
      this.touch();
    }
  }
}
