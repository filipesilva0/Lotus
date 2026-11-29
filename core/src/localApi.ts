// The local API (Advanced mode, 0.18.0): lets other apps on this PC use Lotus's chat model through the
// OpenAI-style API most tools speak (/v1/models, /v1/chat/completions). Off by default. It listens on
// 127.0.0.1 only and every request needs the access key shown in Settings.
//
// Requests are passed to whatever runs chat in Lotus: its own engine (the model is loaded on demand),
// Ollama, or the user's server or cloud service (with its key, which never leaves the core).
//
// Settings live in kv `lotus.localApi.v1`: { enabled, port, key, ollama }.
//
// 0.28.0: it can also answer like Ollama (/api/tags, /api/chat, /api/generate, /api/show, /api/version),
// so apps that only know Ollama plug in too. Those apps can't send a key, so the Ollama-style answers
// are a separate switch (`ollama`), still only for this PC and still closed to web pages.

import type { Server } from 'bun';
import type { Db } from './db';
import { kvGet } from './kv';
import { engineChoice } from '../../src/lib/engineDefaults';
import { authHeader } from './agent/llm';
import type { Builtins } from './engines/manager';
import type { AutomationService } from './automations';

export const LOCAL_API_KEY = 'lotus.localApi.v1';
export const DEFAULT_PORT = 11470;

export interface LocalApiSettings { enabled: boolean; port: number; key: string; /** 0.28: also answer Ollama-style requests (no key needed). */ ollama: boolean }
export interface LocalApiStatus { enabled: boolean; running: boolean; port: number; url: string; ollama: boolean; ollamaUrl: string; error?: string }

export function readLocalApi(db: Db): LocalApiSettings {
  let s: Partial<LocalApiSettings> = {};
  try { s = JSON.parse(kvGet(db, LOCAL_API_KEY) || '{}'); } catch { /* defaults */ }
  const port = typeof s.port === 'number' && s.port >= 1024 && s.port <= 65535 ? Math.round(s.port) : DEFAULT_PORT;
  return { enabled: s.enabled === true, port, key: typeof s.key === 'string' ? s.key : '', ollama: s.ollama === true };
}

/** Where chat requests go right now, with the header that unlocks it. */
export interface Upstream { url: string; auth: string | null; builtin: boolean }

export function chatUpstream(db: Db): Upstream {
  const raw = kvGet(db, 'lotus.settings.v1');
  const backend = engineChoice(raw).llmBackend;
  let s: Record<string, unknown> = {};
  try { s = JSON.parse(raw || '{}'); } catch { /* defaults */ }
  let keys: Record<string, unknown> = {};
  try { keys = JSON.parse(kvGet(db, 'lotus.engineAuth.v1') || '{}'); } catch { /* none */ }
  const bearer = (k: unknown) => authHeader(typeof k === 'string' ? k : undefined);
  if (backend === 'ollama') {
    let ollama = 'http://127.0.0.1:11434';
    try { const m = JSON.parse(kvGet(db, 'lotus.engineUrls.v1') || '{}'); if (m.ollama) ollama = String(m.ollama); } catch { /* default */ }
    return { url: ollama.replace(/\/+$/, ''), auth: bearer(keys.ollama), builtin: false };
  }
  if (backend === 'llamacpp') {
    const url = typeof s.llamacppUrl === 'string' && s.llamacppUrl ? s.llamacppUrl : 'http://127.0.0.1:8080';
    return { url: url.replace(/\/+$/, ''), auth: bearer(keys.llamacpp), builtin: false };
  }
  return { url: '', auth: null, builtin: true };
}

const sameKey = (a: string, b: string) => {
  if (!a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

const err = (status: number, message: string, type = 'invalid_request_error') =>
  new Response(JSON.stringify({ error: { message, type } }), { status, headers: { 'content-type': 'application/json' } });

export class LocalApi {
  private server: Server<undefined> | null = null;
  private error: string | undefined;
  private port = DEFAULT_PORT;

  constructor(private o: { db: Db; builtins?: Builtins; fetch?: typeof fetch; log?: (m: string) => void; automations?: AutomationService }) {}

  status(): LocalApiStatus {
    const s = readLocalApi(this.o.db);
    const port = this.server ? this.port : s.port;
    return { enabled: s.enabled, running: !!this.server, port, url: `http://127.0.0.1:${port}/v1`, ollama: s.ollama, ollamaUrl: `http://127.0.0.1:${port}`, error: this.error };
  }

  /** Starts, stops or moves the server to match the saved settings. */
  apply(): LocalApiStatus {
    const s = readLocalApi(this.o.db);
    const want = s.enabled && s.key.length >= 16;
    if (this.server && (!want || this.port !== s.port)) { this.server.stop(true); this.server = null; }
    this.error = s.enabled && !want ? 'Make an access key first.' : undefined;
    if (want && !this.server) {
      try {
        this.server = Bun.serve({ hostname: '127.0.0.1', port: s.port, idleTimeout: 0, fetch: (req) => this.handle(req) });
        this.port = s.port;
        this.o.log?.(`local API on 127.0.0.1:${s.port}`);
      } catch (e) {
        this.error = /in use|EADDRINUSE/i.test((e as Error).message) ? `Port ${s.port} is already used by another program. Pick another port.` : (e as Error).message;
      }
    }
    return this.status();
  }

  stop() { this.server?.stop(true); this.server = null; }

  private selectedModel(): string {
    try { return String(JSON.parse(kvGet(this.o.db, 'lotus.settings.v1') || '{}').selectedModel ?? ''); } catch { return ''; }
  }

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    // Browsers can't use it: a web page would send its own Origin, and gets no CORS answer.
    if (req.headers.get('origin')) return err(403, 'The Lotus local API is for apps on this PC, not web pages.');
    // A page that rebinds its own domain to 127.0.0.1 still sends its own Host name.
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return err(403, 'Forbidden.');
    const { key, ollama } = readLocalApi(this.o.db);
    const given = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const ollamaPath = url.pathname === '/' || url.pathname.startsWith('/api/');
    if (ollamaPath && ollama) return this.ollama(req, url);
    if (!sameKey(given, key)) return err(401, ollamaPath ? 'Ollama-style answers are off. Turn them on in Lotus → Settings → Models → Local API.' : 'Missing or wrong API key. Copy it from Lotus → Settings → Models → Local API.', 'authentication_error');
    if (ollamaPath) return this.ollama(req, url);

    // 0.34 "Trigger Lotus from any app": GET /v1/automations lists them, POST /v1/automations/run
    // { "name": "…", "text": "…" } starts one (its result goes wherever its steps send it).
    if (url.pathname === '/v1/automations' && req.method === 'GET' && this.o.automations) {
      return Response.json({ automations: this.o.automations.list().map((a) => ({ id: a.id, name: a.name, enabled: a.enabled, trigger: a.trigger.kind })) });
    }
    if (url.pathname === '/v1/automations/run' && req.method === 'POST' && this.o.automations) {
      let body: Record<string, unknown> = {};
      try { body = (await req.json()) as Record<string, unknown>; } catch { return err(400, 'Send JSON: { "name": "…", "text": "…" }.'); }
      const r = this.o.automations.fromApp(String(body.name ?? body.id ?? ''), String(body.text ?? '').slice(0, 200_000));
      return 'error' in r ? err(404, r.error) : Response.json({ ok: true, started: r.name });
    }

    const fetchFn = this.o.fetch ?? fetch;
    const up = chatUpstream(this.o.db);
    try {
      if (url.pathname === '/v1/models' && req.method === 'GET') {
        if (up.builtin) return Response.json({ object: 'list', data: (await this.models()).map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'lotus' })) });
        const r = await fetchFn(`${up.url}/v1/models`, { headers: up.auth ? { authorization: up.auth } : {} });
        return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'application/json' } });
      }
      if ((url.pathname === '/v1/chat/completions' || url.pathname === '/v1/completions' || url.pathname === '/v1/embeddings') && req.method === 'POST') {
        const body = (await req.json()) as Record<string, unknown>;
        const r = await this.upstream(url.pathname, body, req.signal);
        return new Response(r.body, { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' } });
      }
      return err(404, `Lotus's local API has no ${req.method} ${url.pathname}. It answers GET /v1/models, POST /v1/chat/completions, GET /v1/automations and POST /v1/automations/run.`);
    } catch (e) {
      if (e instanceof ApiError) return err(e.status, e.message);
      return err(502, `Lotus couldn't reach its chat engine: ${(e as Error).message}`, 'server_error');
    }
  }

  /** The chat models other apps can name: Lotus's own downloads, or what the chosen engine lists. */
  /** The chat models Lotus can use right now (0.35.1: public, for the phone bots' /model). */
  async models(): Promise<{ id: string; bytes: number }[]> {
    const up = chatUpstream(this.o.db);
    if (up.builtin) return (this.o.builtins?.installed() ?? []).filter((m) => m.kind === 'chat').map((m) => ({ id: m.id, bytes: m.bytes }));
    const r = await (this.o.fetch ?? fetch)(`${up.url}/v1/models`, { headers: up.auth ? { authorization: up.auth } : {} });
    if (!r.ok) return [];
    const j = (await r.json().catch(() => ({}))) as { data?: { id?: string }[] };
    return (j.data ?? []).filter((m) => m.id).map((m) => ({ id: String(m.id), bytes: 0 }));
  }

  /** Sends an OpenAI-style request to whatever runs chat in Lotus (the model is loaded on demand). */
  private async upstream(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    const up = chatUpstream(this.o.db);
    if (!body.model) body.model = this.selectedModel();
    if (!body.model) throw new ApiError(400, 'Say which model to use (model), or pick one in Lotus first.');
    let base = up.url;
    if (up.builtin) {
      if (!this.o.builtins) throw new ApiError(503, "Lotus's own engine isn't available in this build.");
      base = (await this.o.builtins.ensureChat(String(body.model), { auto: true })).replace(/\/+$/, '');
    }
    return (this.o.fetch ?? fetch)(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(up.auth ? { authorization: up.auth } : {}) },
      body: JSON.stringify(body),
      signal,
    });
  }

  // ── Ollama-style answers (0.28.0) ──────────────────────────────────────

  private async ollama(req: Request, url: URL): Promise<Response> {
    const p = url.pathname;
    try {
      if (p === '/' || p === '/api') return new Response('Ollama is running', { headers: { 'content-type': 'text/plain' } });
      if (p === '/api/version') return Response.json({ version: OLLAMA_VERSION });
      if (p === '/api/tags' || p === '/api/ps') {
        const list = await this.models();
        return Response.json({ models: list.map((m) => ollamaModel(m.id, m.bytes)) });
      }
      if (req.method !== 'POST') return ollamaErr(404, `Lotus answers GET /api/tags and /api/version, and POST /api/chat, /api/generate and /api/show.`);
      const body = (await req.json().catch(() => ({}))) as OllamaBody;
      if (p === '/api/show') {
        const name = String(body.model ?? body.name ?? '') || this.selectedModel();
        return Response.json({ modelfile: '', parameters: '', template: '', details: ollamaModel(name, 0).details, model_info: {}, capabilities: ['completion'] });
      }
      if (p === '/api/chat' || p === '/api/generate') {
        const messages = p === '/api/chat' ? toOpenAiMessages(body.messages ?? []) : [
          ...(body.system ? [{ role: 'system', content: String(body.system) }] : []),
          ...toOpenAiMessages([{ role: 'user', content: String(body.prompt ?? ''), images: body.images }]),
        ];
        const model = String(body.model ?? '') || this.selectedModel();
        // An empty generate request only loads the model (what Ollama does).
        if (p === '/api/generate' && !body.prompt) return Response.json({ model, created_at: new Date().toISOString(), response: '', done: true, done_reason: 'load' });
        const stream = body.stream !== false;
        const o = body.options ?? {};
        const r = await this.upstream('/v1/chat/completions', {
          model, messages, stream,
          ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
          ...(o.top_p !== undefined ? { top_p: o.top_p } : {}),
          ...(o.num_predict !== undefined && o.num_predict > 0 ? { max_tokens: o.num_predict } : {}),
          ...(o.stop ? { stop: o.stop } : {}),
          ...(body.format === 'json' ? { response_format: { type: 'json_object' } } : {}),
        }, req.signal);
        if (!r.ok) return ollamaErr(r.status, (await r.text()).slice(0, 500) || `The chat engine answered HTTP ${r.status}.`);
        const shape = p === '/api/chat' ? 'chat' : 'generate';
        const t0 = performance.now();
        if (!stream) {
          const j = (await r.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
          return Response.json(ollamaChunk(shape, model, j.choices?.[0]?.message?.content ?? '', true, t0, j.usage));
        }
        return new Response(sseToNdjson(r.body!, shape, model, t0), { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' } });
      }
      return ollamaErr(404, `Lotus has no ${req.method} ${p}.`);
    } catch (e) {
      if (e instanceof ApiError) return ollamaErr(e.status, e.message);
      return ollamaErr(502, `Lotus couldn't reach its chat engine: ${(e as Error).message}`);
    }
  }
}

class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

/** The Ollama version Lotus says it speaks like (apps check for a recent one). */
export const OLLAMA_VERSION = '0.12.0';

interface OllamaMsg { role?: string; content?: string; images?: string[] }
interface OllamaBody { model?: string; name?: string; messages?: OllamaMsg[]; prompt?: string; system?: string; images?: string[]; stream?: boolean; format?: unknown; options?: { temperature?: number; top_p?: number; num_predict?: number; stop?: string[] } }

const ollamaErr = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });

/** A model the way Ollama lists it. */
export function ollamaModel(name: string, bytes: number) {
  const quant = /(I?Q\d(?:_[A-Z0-9]+)*|BF16|F16)/i.exec(name)?.[1]?.toUpperCase() ?? '';
  const params = /(\d+(?:\.\d+)?)\s*b\b/i.exec(name.replace(/[-_]/g, ' '))?.[1];
  return { name, model: name, modified_at: new Date(0).toISOString(), size: bytes, digest: '', details: { format: 'gguf', family: '', families: [], parameter_size: params ? `${params}B` : '', quantization_level: quant } };
}

/** Ollama messages (images as base64 beside the text) as OpenAI-style ones (image parts). */
export function toOpenAiMessages(list: OllamaMsg[]): { role: string; content: unknown }[] {
  return list.map((m) => {
    const role = m.role === 'assistant' || m.role === 'system' || m.role === 'tool' ? m.role : 'user';
    const imgs = Array.isArray(m.images) ? m.images.filter((x) => typeof x === 'string' && x) : [];
    if (!imgs.length) return { role, content: String(m.content ?? '') };
    return { role, content: [{ type: 'text', text: String(m.content ?? '') }, ...imgs.map((b) => ({ type: 'image_url', image_url: { url: b.startsWith('data:') ? b : `data:image/png;base64,${b}` } }))] };
  });
}

function ollamaChunk(shape: 'chat' | 'generate', model: string, text: string, done: boolean, t0: number, usage?: { prompt_tokens?: number; completion_tokens?: number }) {
  const base = { model, created_at: new Date().toISOString(), ...(shape === 'chat' ? { message: { role: 'assistant', content: text } } : { response: text }), done };
  if (!done) return base;
  const ns = Math.round((performance.now() - t0) * 1e6);
  return { ...base, done_reason: 'stop', total_duration: ns, load_duration: 0, prompt_eval_count: usage?.prompt_tokens ?? 0, eval_count: usage?.completion_tokens ?? 0, eval_duration: ns };
}

/** An OpenAI-style event stream as Ollama's one-JSON-per-line stream. */
export function sseToNdjson(body: ReadableStream<Uint8Array>, shape: 'chat' | 'generate', model: string, t0 = performance.now()): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let buf = '';
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  let ended = false;
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      // Keep reading until a line comes out (a chunk can end mid-line) or the stream ends.
      for (;;) {
      let sent = false;
      const { value, done } = await reader.read();
      if (value) buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = done ? '' : lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        try {
          const j = JSON.parse(data) as { choices?: { delta?: { content?: string } }[]; usage?: typeof usage };
          if (j.usage) usage = j.usage;
          const text = j.choices?.[0]?.delta?.content;
          if (text) { ctrl.enqueue(enc.encode(`${JSON.stringify(ollamaChunk(shape, model, text, false, t0))}\n`)); sent = true; }
        } catch { /* a partial or odd line */ }
      }
      if (done && !ended) { ended = true; ctrl.enqueue(enc.encode(`${JSON.stringify(ollamaChunk(shape, model, '', true, t0, usage))}\n`)); ctrl.close(); }
      if (done || sent) return;
      }
    },
    cancel(reason) { void reader.cancel(reason); },
  });
}
