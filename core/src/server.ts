// The core's local API. Listens on 127.0.0.1 only, on a port the OS picks, and answers only
// requests that carry the session token the Lotus app generated when it started the core.
//
//   GET    /health                       liveness (no token, reveals nothing)
//   GET    /v1/info                      version, schema, folders
//   GET    /v1/kv                        every key → value
//   PUT    /v1/kv                        { set: {k: v}, remove: [k], origin } (atomic; broadcast)
//   POST   /v1/kv/migrate                { items: {k: v} } one-time import from browser storage
//   POST   /v1/media?name=&type=&dir=&numbered=1&reuse=1   raw bytes → { path, ... } saved under Lotus Studio
//   GET    /v1/media/<path>              the file (token may be passed as ?t= for <img>/<audio>)
//   DELETE /v1/media/<path>
//   GET    /v1/media-list?kind=image
//   GET    /v1/image-tool/<id>           a downloaded helper model (0.30: the background remover's ONNX file)
//   GET    /v1/video-preview?projectId=&file=   the Video editor's preview copy of a file (0.22)
//   GET    /v1/work-file?workId=&file=   a video, sound or picture from a Work job's folder (0.21)
//   POST   /v1/work-file?workId=&name=   raw bytes → saved in that folder (videos, pictures, sound only)
//   POST   /v1/shelf?name=  · GET /v1/shelf · GET|DELETE /v1/shelf/<name>   the island's shelf (0.23, shelf.ts)
//   POST   /v1/rpc/<method>              JSON args → JSON result (memory, agent_*: see agent/service.ts)
//   GET    /v1/events?t=                 WebSocket: { type: 'kv', set, remove, origin } · { type: 'agent', runId, kind, … } · { type: 'memory' }
//   GET    /v1/stream                    the same events as one JSON object per line (a streamed HTTP response).
//                                        The desktop app uses this through Tauri's HTTP client, because WebView2
//                                        may block a page from opening connections to 127.0.0.1 (session 16).

import { answerQuestion, bookSnapshot, setBookSettings } from './novel/tools';
import { Book } from './novel/book';
import type { Server, ServerWebSocket } from 'bun';
import { Db, schemaVersion, SCHEMA_VERSION } from './db';
import { KvChange, kvAll, kvApply, kvMigrate } from './kv';
import * as mem from './memory';
import { deleteMedia, listMedia, MAX_MEDIA, MediaKind, mimeFor, newImageFolder, resolveMedia, saveMedia } from './media';
import { AgentService, openCommand, type StartArgs } from './agent/service';
import { exportChat, writeRules } from './chatFiles';
import { BoardService, boardRpc } from './scheduler';
import { readHardware } from './hardware';
import { Builtins } from './engines/manager';
import { builtinRpc } from './engines/rpc';
import { codeLangs, langOf, runCode, runSummary } from './sandbox';
import { isImageTool } from '../../src/images/tools';
import { kvGet } from './kv';
import { webSearchRpc } from './tools/web';
import { Licence, type LicenceOptions } from './licence';
import { McpHub, MCP_KEY } from './mcp';
import { LocalApi, LOCAL_API_KEY } from './localApi';
import { SHARE_KEY } from './engines/share';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { AUDIO_EXT, PICTURE_EXT, VIDEO_EXT } from './tools/video';
import { VideoEditService } from './video/editService';
import { MAX_SHELF_FILE, Shelf, fetchCalendar, type ShelfTarget } from './shelf';
import { appendNote } from './quickNotes';
import { captureScreen } from './tools/computer';
import { guardFetch, privacyOn } from './privacy';
import { SafetyService } from './safety';
import { AutomationService, automationRpc } from './automations';
import { PhoneService, phoneRpc } from './phone';
import { makeVoiceNote } from './voiceNote';
import { runProgram } from './video/run';
import { entryById } from '../../src/models/library';

const MAX_WORK_UPLOAD = 4 * 1024 ** 3;
/** A safe file name for a video, picture or sound added to a Work folder; null for anything else. */
export function mediaUploadName(raw: string): string | null {
  const n = basename(String(raw).replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"|?*]/g, '').trim().replace(/^\.+/, '').slice(0, 120);
  const ext = (/\.[a-z0-9]{1,5}$/i.exec(n)?.[0] ?? '').toLowerCase();
  return n && (VIDEO_EXT.has(ext) || PICTURE_EXT.has(ext) || AUDIO_EXT.has(ext)) ? n : null;
}

// 0.39 (critique #14): the core said "0.3.1" inside a 0.35.2 app, which confused support logs. A release
// build bakes in the app's own version (scripts/build.ts, from the release's VERSION); a dev run says "dev".
declare const LOTUSD_APP_VERSION: string | undefined;
export const VERSION: string = typeof LOTUSD_APP_VERSION === 'string' && LOTUSD_APP_VERSION ? LOTUSD_APP_VERSION : 'dev';

export interface CoreOptions {
  db: Db;
  studio: string;
  token: string;
  port?: number;
  /** Extra browser origins allowed to call the API (tests, dev server). */
  origins?: string[];
  log?: (msg: string) => void;
  /** Engine and web access for the agent (tests pass a fake). */
  fetch?: typeof fetch;
  /** Tests: a fixed machine and fake GitHub / Hugging Face addresses for the built-in engines. */
  builtins?: Partial<ConstructorParameters<typeof Builtins>[0]>;
  /** Run the routine scheduler and task auto-runner (default on; tests may turn it off). */
  scheduler?: boolean;
  /** Tests: Lotus Pro licence options (fake Freemius, fixed clock, temp trial marker). */
  licence?: Partial<LicenceOptions>;
  /** Tests: fake Telegram and Discord addresses for the phone bots (0.34). */
  phone?: { telegramApi?: string; discordApi?: string; pollSeconds?: number };
}

const DEFAULT_ORIGINS = ['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost', 'http://127.0.0.1:3000', 'http://localhost:3000'];

type Json = Record<string, unknown>;
type Rpc = (db: Db, args: Json) => unknown;

const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** RPC methods keep the names the Rust commands had, so the web layer's calls map one to one. */
export const RPC: Record<string, Rpc> = {
  mem_status: (db) => mem.status(db),
  mem_index: (db, a) => mem.indexMessages(db, Array.isArray(a.messages) ? (a.messages as mem.IndexedMsg[]) : []),
  mem_forget_session: (db, a) => { mem.forgetSession(db, str(a.sessionId)); return null; },
  mem_wipe_history: (db) => { mem.wipeHistory(db); return null; },
  mem_search: (db, a) => mem.searchMessages(db, str(a.query), str(a.excludeSession), num(a.limit, 6)),
  memories_list: (db) => mem.listMemories(db),
  memories_put: (db, a) => { mem.putMemories(db, Array.isArray(a.items) ? (a.items as mem.MemoryRow[]) : []); return null; },
  memories_delete: (db, a) => { mem.deleteMemory(db, str(a.id)); return null; },
  memories_search: (db, a) => mem.searchMemories(db, str(a.query), num(a.limit, 8), { tiers: Array.isArray(a.tiers) ? a.tiers.map(String) : undefined, chatId: a.chatId ? str(a.chatId) : undefined, folderId: a.folderId ? str(a.folderId) : undefined }),
  memories_touch: (db, a) => { mem.touchMemories(db, Array.isArray(a.ids) ? a.ids.map(String) : []); return null; },
  skills_list: (db) => mem.listSkills(db),
  skills_put: (db, a) => mem.putSkill(db, a.skill as mem.SkillRow),
  skills_delete: (db, a) => { mem.deleteSkill(db, str(a.id)); return null; },
  skills_search: (db, a) => mem.searchSkills(db, str(a.query), num(a.limit, 3)),
  // Live CPU / RAM / GPU readings (Engines & Models → Hardware & Runtime).
  hw_live: () => readHardware(),
  // Chat's Web button, tasks and routines search through the core, so every search shares one queue,
  // one cache and Lotus Search's engine fallback (tools/web.ts).
  // 0.27: privacy mode refuses the search before it leaves the PC.
  web_search: (db, a) => webSearchRpc(db, str(a.query), num(a.limit, 6), guardFetch(() => privacyOn(db))),
};

/** Constant-time comparison so the token can't be guessed byte by byte from timings. */
function sameToken(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Lotus Pro (0.18.0): licence key, trial, and whether Pro features are unlocked. */
async function proRpc(lic: Licence, method: string, a: Json): Promise<{ found: boolean; value?: unknown }> {
  switch (method) {
    case 'pro_status': return { found: true, value: lic.status() };
    case 'pro_chat_ok': return { found: true, value: lic.noteChatSuccess() };
    case 'pro_activate': return { found: true, value: await lic.activate(str(a.key), a.label ? str(a.label) : undefined) };
    case 'pro_recheck': return { found: true, value: await lic.recheck(a.force === true) };
    case 'pro_deactivate': return { found: true, value: await lic.deactivate() };
    default: return { found: false };
  }
}

/** Agent methods: they need the running service (events, approvals), not just the database. */
function agentRpc(agent: AgentService, o: CoreOptions, method: string, a: Json): { found: boolean; value?: unknown } {
  switch (method) {
    case 'agent_start': return { found: true, value: agent.start(a as unknown as StartArgs) };
    case 'agent_decide': return { found: true, value: agent.decide(str(a.runId), str(a.stepId), a.allow === true, a.always === true, str(a.change)) };
    case 'agent_stop': return { found: true, value: agent.stop(str(a.runId)) };
    case 'agent_tools': return { found: true, value: { tools: agent.describeTools(), folders: agent.folders(Array.isArray(a.folders) ? a.folders.map(String) : []), studio: o.studio } };
    case 'agent_run': return { found: true, value: agent.run(str(a.runId)) };
    case 'agent_runs': return { found: true, value: agent.list(num(a.limit, 50), { source: a.source ? str(a.source) : undefined, ref: a.ref ? str(a.ref) : undefined, query: a.query ? str(a.query) : undefined, before: a.before ? num(a.before, 0) : undefined }) };
    case 'agent_answer': return { found: true, value: agent.answer(str(a.runId), str(a.askId), str(a.answer)) };
    case 'work_artifacts': return { found: true, value: agent.artifacts(str(a.workId)) };
    case 'work_artifact': return { found: true, value: agent.artifactText(str(a.workId), str(a.file)) };
    case 'work_open': return { found: true, value: agent.artifactOpen(str(a.workId), str(a.file)) };
    case 'work_dir': return { found: true, value: agent.workDir(str(a.workId)) };
    // 0.51: the Book panel (Novel mode).
    case 'novel_book': return { found: true, value: bookSnapshot(agent.workDir(str(a.workId))) };
    case 'novel_answer': { const b = Book.at(agent.workDir(str(a.workId)) ?? undefined); return { found: true, value: b ? answerQuestion(b, str(a.id), str(a.answer)) : null }; }
    case 'novel_settings': return { found: true, value: setBookSettings(agent.workDir(str(a.workId)), { ask: str(a.ask), pace: str(a.pace) }) };
    case 'novel_scene': {
      const b = Book.at(agent.workDir(str(a.workId)) ?? undefined);
      return { found: true, value: b ? (num(a.scene, 0) > 0 ? b.scene(num(a.chapter, 0), num(a.scene, 0)) : b.chapterText(num(a.chapter, 0))) : null };
    }
    // 0.25: Chat's export, and the rules editor.
    case 'chat_export': return { found: true, value: exportChat(o.studio, { title: str(a.title), format: str(a.format), markdown: str(a.markdown) }) };
    case 'chat_export_open': {
      const p = str(a.path);
      if (!p.startsWith(join(o.studio, 'Exports'))) throw new Error('Lotus only opens its own exports.');
      Bun.spawn(openCommand(p), { stdout: 'ignore', stderr: 'ignore' });
      return { found: true, value: true };
    }
    case 'rules_write': return { found: true, value: writeRules(str(a.root), str(a.rel), str(a.content)) };
    // 0.9.5: a new folder under Images/ for one generation, named from its prompt or title.
    case 'media_folder': return { found: true, value: { dir: newImageFolder(o.studio, str(a.name)) } };
    default: return { found: false };
  }
}

/** 0.22: the Video editor (video/editService.ts). */
async function videoRpc(v: VideoEditService, method: string, a: Json): Promise<{ found: boolean; value?: unknown }> {
  switch (method) {
    case 'video_project_get': return { found: true, value: v.projectGet(str(a.projectId)) };
    case 'video_project_put': return { found: true, value: v.projectPut(str(a.projectId), a.project) };
    case 'video_media': return { found: true, value: await v.media(str(a.projectId), Array.isArray(a.files) ? a.files.map(String) : undefined) };
    case 'video_job': return { found: true, value: v.start(str(a.projectId), str(a.op), (a.args && typeof a.args === 'object' ? a.args : {}) as Json) };
    case 'video_stop': return { found: true, value: v.stop(str(a.jobId)) };
    case 'video_jobs': return { found: true, value: v.list() };
    case 'video_copy': return { found: true, value: v.copy(str(a.fromId), str(a.toId), Array.isArray(a.files) ? a.files.map(String) : []) };
    default: return { found: false };
  }
}

export type CoreServer = Server<{ id: number }> & { agent: AgentService; builtins: Builtins; board: BoardService; licence: Licence; mcp: McpHub; localApi: LocalApi; video: VideoEditService; safety: SafetyService; automations: AutomationService; phone: PhoneService };

export function startServer(o: CoreOptions): CoreServer {
  const log = o.log ?? (() => undefined);
  const origins = new Set([...DEFAULT_ORIGINS, ...(o.origins ?? [])]);
  const sockets = new Set<ServerWebSocket<{ id: number }>>();
  let nextId = 1;

  const cors = (req: Request): Record<string, string> => {
    const origin = req.headers.get('origin');
    if (!origin || !origins.has(origin)) return {};
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, PUT, POST, DELETE, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, x-lotus-name',
      'access-control-max-age': '600',
      // Chromium's Private Network Access preflight (pages reaching 127.0.0.1).
      'access-control-allow-private-network': 'true',
      vary: 'origin',
    };
  };
  const json = (req: Request, body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...cors(req) } });
  const fail = (req: Request, status: number, error: string) => json(req, { error }, status);

  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const enc = new TextEncoder();
  const broadcast = (event: Json) => {
    const msg = JSON.stringify(event);
    for (const s of sockets) { try { s.send(msg); } catch { /* closed */ } }
    const line = enc.encode(`${msg}\n`);
    for (const c of streams) { try { c.enqueue(line); } catch { streams.delete(c); } }
  };
  // Keeps idle streams from being cut by anything in between, and finds dead ones.
  const keepAlive = setInterval(() => { const l = enc.encode('{"type":"ping"}\n'); for (const c of streams) { try { c.enqueue(l); } catch { streams.delete(c); } } }, 5_000);
  (keepAlive as { unref?: () => void }).unref?.();
  const kvSetCore = (key: string, value: string) => {
    const done = kvApply(o.db, { set: { [key]: value }, remove: [] });
    broadcast({ type: 'kv', ...done, origin: 'core' });
  };
  // 0.27: every request the core makes goes through privacy mode's check (this computer and the home
  // network only, while it is on).
  const net = guardFetch(() => privacyOn(o.db), o.fetch ?? fetch);
  const codeRuns = new Map<string, AbortController>();
  const safety = new SafetyService({ db: o.db, studio: o.studio, version: VERSION, broadcast, log });
  if (o.scheduler !== false) safety.start();
  const builtins = new Builtins({ studio: o.studio, broadcast, kvGet: (k) => kvGet(o.db, k), kvSet: kvSetCore, fetch: net, log, ...o.builtins });
  try { builtins.ensureFolders(); } catch (e) { log(`could not create the Models folders: ${(e as Error).message}`); }
  // Copied voices in videos follow the Pro switch (0.21); `licence` is made just below and read later.
  const agent = new AgentService({ db: o.db, studio: o.studio, broadcast, fetch: net, log, builtins, checkpoints: safety.checkpoints, proUnlocked: () => { const s = licence.status(); return !s.locks || s.unlocked; } });
  // 0.22: the Video editor runs its own jobs (no chat model needed), with the same tool context as Work.
  const shelf = new Shelf(o.studio);
  const shelfJobs = new Map<string, AbortController>();
  const video = new VideoEditService({
    workDir: (id) => agent.workDir(id), broadcast,
    toolCtx: (dir, signal, progress) => ({ db: o.db, studio: o.studio, builtins, proUnlocked: () => { const s = licence.status(); return !s.locks || s.unlocked; }, folders: [], kvSet: kvSetCore, kvGet: (k) => kvGet(o.db, k), fetch: net, memoryOn: false, workDir: dir, signal, progress }),
  });
  // Phase 2: the task board, routines and their scheduler live here, next to the agent.
  const board = new BoardService({ db: o.db, agent, broadcast, log });
  agent.board = board;
  if (o.scheduler !== false) board.start();
  // 0.34: automations (when this happens, do that) and the phone bots, next to the board.
  const phoneBox: { p?: PhoneService } = {};
  const automations = new AutomationService({ db: o.db, studio: o.studio, board, agent, builtins, broadcast, log, phoneSend: (text, file) => phoneBox.p ? phoneBox.p.send(text, file) : Promise.resolve('Phone is not ready.') });
  const phone = phoneBox.p = new PhoneService({ db: o.db, studio: o.studio, board, automations, broadcast, fetch: net, log,
    models: async () => (await localApi.models()).map((m) => m.id),
    sees: (m) => { const x = builtins.installed().find((i) => i.id === m); return x ? !!x.mmproj : null; },
    // 0.40: spoken replies from the phone, in your Lotus voice (a voice that needs a recording to copy is skipped).
    voiceNote: (text, signal) => makeVoiceNote({
      speak: (say) => {
        let s: { builtinVoice?: string; builtinSpeaker?: number } = {};
        try { s = JSON.parse(kvGet(o.db, 'lotus.settings.v1') || '{}'); } catch { /* defaults */ }
        const plain = builtins.installed().filter((m) => m.kind === 'voice' && !entryById(m.id)?.tags.includes('Cloning'));
        const voice = plain.find((m) => m.id === s.builtinVoice) ?? plain[0];
        if (!voice) throw new Error('no Lotus voice is downloaded');
        return builtins.speak(voice.id, say, { speaker: voice.id === s.builtinVoice && typeof s.builtinSpeaker === 'number' ? s.builtinSpeaker : 0, signal });
      },
      ffmpeg: () => builtins.videoTool('ffmpeg'),
      run: async (exe, args, signal) => { await runProgram(exe, args, { signal }); },
    }, text, signal),
    ...o.phone });
  if (o.scheduler !== false) { automations.start(); phone.apply(); }
  // MCP tool servers (Advanced mode): started now and whenever their list changes.
  const mcp = new McpHub({ kvGet: (k) => kvGet(o.db, k), fetch: net, log, onChange: () => broadcast({ type: 'mcp' }) });
  agent.mcp = mcp;
  if (mcp.configs().length) void mcp.ready();
  // The local API for other apps (Advanced mode): off unless turned on in Settings.
  const localApi = new LocalApi({ db: o.db, builtins, fetch: o.fetch, log, automations });
  if (o.scheduler !== false) localApi.apply();
  // 0.42 Share chat with my network: started with the core (so Start with Windows brings it back) when it is on.
  if (o.scheduler !== false) void builtins.applyShare();
  const licence = new Licence({ dataDir: o.db.dir, fetch: net, log, ...o.licence });
  // The 30-day recheck: once shortly after start, then daily. It never blocks anything when offline.
  if (o.scheduler !== false) {
    const recheck = () => { licence.recheck().then((s) => broadcast({ type: 'pro', status: s })).catch(() => undefined); };
    const first = setTimeout(recheck, 30_000);
    const daily = setInterval(recheck, 86_400_000);
    (first as { unref?: () => void }).unref?.();
    (daily as { unref?: () => void }).unref?.();
  }

  const server = Bun.serve<{ id: number }, never>({
    hostname: '127.0.0.1',
    // Bun closes a connection after 10 s without traffic; /v1/stream pings every 5 s, so 30 s is plenty.
    idleTimeout: 30,
    port: o.port ?? 0,
    maxRequestBodySize: MAX_WORK_UPLOAD + 1024 * 1024,
    async fetch(req, srv) {
      const url = new URL(req.url);
      // Only this machine's loopback names: a web page that rebinds its own domain to 127.0.0.1
      // still sends its own Host header and is refused.
      const host = (req.headers.get('host') ?? '').toLowerCase();
      if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return new Response('Forbidden', { status: 403 });

      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
      if (url.pathname === '/health') return json(req, { ok: true });

      const auth = req.headers.get('authorization') ?? '';
      const given = auth.startsWith('Bearer ') ? auth.slice(7) : (url.searchParams.get('t') ?? '');
      if (!sameToken(given, o.token)) return fail(req, 401, 'Missing or wrong Lotus core token.');

      try {
        if (url.pathname === '/v1/events') {
          if (srv.upgrade(req, { data: { id: nextId++ } })) return undefined as unknown as Response;
          return fail(req, 400, 'Expected a WebSocket upgrade.');
        }
        if (url.pathname === '/v1/stream' && req.method === 'GET') {
          let ctrl: ReadableStreamDefaultController<Uint8Array> | null = null;
          const body = new ReadableStream<Uint8Array>({
            start(c) { ctrl = c; streams.add(c); c.enqueue(enc.encode(`${JSON.stringify({ type: 'hello', version: VERSION })}\n`)); },
            cancel() { if (ctrl) streams.delete(ctrl); },
          });
          req.signal.addEventListener('abort', () => { if (ctrl) { streams.delete(ctrl); try { ctrl.close(); } catch { /* closed */ } } });
          return new Response(body, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', ...cors(req) } });
        }
        if (url.pathname === '/v1/info' && req.method === 'GET') {
          return json(req, { version: VERSION, schema: schemaVersion(o.db), latestSchema: SCHEMA_VERSION, dataDir: o.db.dir, dbPath: o.db.path, studioDir: o.studio, fts5: o.db.fts, pid: process.pid });
        }
        if (url.pathname === '/v1/kv') {
          if (req.method === 'GET') return json(req, { items: kvAll(o.db) });
          if (req.method === 'PUT') {
            const body = (await req.json()) as Partial<KvChange> & { origin?: string };
            const done = kvApply(o.db, { set: body.set ?? {}, remove: body.remove ?? [] });
            if (Object.keys(done.set).length || done.remove.length) broadcast({ type: 'kv', ...done, origin: str(body.origin) });
            if (MCP_KEY in done.set || done.remove.includes(MCP_KEY)) void mcp.ready();
            if (LOCAL_API_KEY in done.set || done.remove.includes(LOCAL_API_KEY)) localApi.apply();
            if (SHARE_KEY in done.set || done.remove.includes(SHARE_KEY)) void builtins.applyShare();
            // 0.34: privacy mode switched on or off: the phone bots pause or go on.
            if ('lotus.settings.v1' in done.set) phone.privacyChanged();
            return json(req, { ok: true });
          }
        }
        if (url.pathname === '/v1/kv/migrate' && req.method === 'POST') {
          const body = (await req.json()) as { items?: Record<string, string> };
          const r = kvMigrate(o.db, body.items ?? {});
          if (r) log(`imported ${r.added} keys from browser storage`);
          return json(req, r ? { migrated: true, added: r.added } : { migrated: false });
        }
        if (url.pathname === '/v1/media' && req.method === 'POST') {
          const type = req.headers.get('content-type') ?? url.searchParams.get('type') ?? '';
          const dir = url.searchParams.get('dir');
          // The server takes Work uploads up to 4 GB (0.21); pictures and recordings stay at 200 MB.
          if (Number(req.headers.get('content-length') ?? 0) > MAX_MEDIA) return fail(req, 413, 'That file is over 200 MB.');
          const row = await saveMedia(o.db, o.studio, await req.arrayBuffer(), type, url.searchParams.get('name') ?? 'file', new Date(),
            { dir: dir ?? undefined, numbered: url.searchParams.get('numbered') === '1', reuse: url.searchParams.get('reuse') === '1' });
          return json(req, row);
        }
        if (url.pathname === '/v1/media-list' && req.method === 'GET') {
          const kind = url.searchParams.get('kind');
          return json(req, { items: listMedia(o.db, kind === 'image' || kind === 'audio' ? (kind as MediaKind) : undefined) });
        }
        // 0.21: a video, sound or picture a Work job made, for the Artifacts panel's player.
        // 0.21: the Video page puts the user's video or pictures in a Work job's folder for the video tools.
        if (url.pathname === '/v1/work-file' && req.method === 'POST') {
          const dir = agent.workDir(url.searchParams.get('workId') ?? '');
          const name = mediaUploadName(url.searchParams.get('name') ?? '');
          if (!dir || !name) return fail(req, 400, 'Only videos, pictures and sound files can be added here.');
          const size = Number(req.headers.get('content-length') ?? 0);
          if (size > MAX_WORK_UPLOAD) return fail(req, 413, 'That file is over 4 GB.');
          mkdirSync(dir, { recursive: true });
          await Bun.write(join(dir, name), new Response(req.body));
          return json(req, { file: name });
        }
        if (url.pathname === '/v1/work-file' && req.method === 'GET') {
          const full = agent.artifactPath(url.searchParams.get('workId') ?? '', url.searchParams.get('file') ?? '');
          if (!full) return fail(req, 404, 'That artifact is no longer in the work folder.');
          return new Response(Bun.file(full), { headers: { 'content-type': /\.webm$/i.test(full) ? 'video/webm' : mimeFor(full), 'cache-control': 'no-store', ...cors(req) } });
        }
        // 0.22: what the Video editor previews: a video's 360p copy, or the picture or sound itself.
        if (url.pathname === '/v1/video-preview' && req.method === 'GET') {
          const full = video.previewPath(url.searchParams.get('projectId') ?? '', url.searchParams.get('file') ?? '');
          if (!full) return fail(req, 404, 'That file is no longer in the project.');
          return new Response(Bun.file(full), { headers: { 'content-type': /\.webm$/i.test(full) ? 'video/webm' : /\.(mp4|mov|m4v|mkv|avi)$/i.test(full) ? 'video/mp4' : mimeFor(full), 'cache-control': 'no-store', ...cors(req) } });
        }
        // 0.30: a helper model the Images page runs itself (the background remover's ONNX file).
        if (url.pathname.startsWith('/v1/image-tool/') && req.method === 'GET') {
          const id = decodeURIComponent(url.pathname.slice('/v1/image-tool/'.length));
          const t = isImageTool(id) ? builtins.imageTools()[id] : null;
          if (!t?.have) return fail(req, 404, 'That helper model is not downloaded yet.');
          return new Response(Bun.file(t.path), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', ...cors(req) } });
        }
        if (url.pathname.startsWith('/v1/media/')) {
          const rel = decodeURIComponent(url.pathname.slice('/v1/media/'.length));
          const full = resolveMedia(o.studio, rel);
          if (!full) return fail(req, 400, 'That path is outside the Images and Audio folders.');
          if (req.method === 'GET') {
            const f = Bun.file(full);
            if (!(await f.exists())) return fail(req, 404, 'That file is no longer in the Lotus Studio folder.');
            return new Response(f, { headers: { 'content-type': mimeFor(full), 'cache-control': 'private, max-age=31536000, immutable', ...cors(req) } });
          }
          if (req.method === 'DELETE') { deleteMedia(o.db, o.studio, rel); return json(req, { ok: true }); }
        }
        // 0.23: the island's shelf: files dropped on the island, kept in Lotus Studio/Shelf.
        if (url.pathname === '/v1/shelf') {
          if (req.method === 'GET') return json(req, { items: shelf.list() });
          if (req.method === 'POST') {
            if (Number(req.headers.get('content-length') ?? 0) > MAX_SHELF_FILE) return fail(req, 413, 'That file is over 2 GB.');
            return json(req, await shelf.save(req.body ?? new ArrayBuffer(0), url.searchParams.get('name') ?? 'file'));
          }
        }
        if (url.pathname.startsWith('/v1/shelf/')) {
          const name = decodeURIComponent(url.pathname.slice('/v1/shelf/'.length));
          const full = shelf.path(name);
          if (!full) return fail(req, 404, 'That file is no longer on the shelf.');
          if (req.method === 'GET') return new Response(Bun.file(full), { headers: { 'content-type': mimeFor(full), 'cache-control': 'no-store', ...cors(req) } });
          if (req.method === 'DELETE') { shelf.remove(name); return json(req, { ok: true }); }
        }
        if (url.pathname.startsWith('/v1/rpc/') && req.method === 'POST') {
          const method = url.pathname.slice('/v1/rpc/'.length);
          const fn = Object.prototype.hasOwnProperty.call(RPC, method) ? RPC[method] : undefined;
          const text = await req.text();
          const raw = (text ? JSON.parse(text) : {}) as Json;
          const args = raw && typeof raw === 'object' ? raw : {};
          if (!fn) {
            const b = await builtinRpc(builtins, o.db, o.studio, method, args, broadcast);
            if (b.found) return json(req, { result: b.value ?? null });
            if (method === 'shelf_path') return json(req, { result: shelf.path(String(args.name ?? '')) });
            if (method === 'shelf_convert') {
              const ffmpeg = builtins.videoTool('ffmpeg');
              if (!ffmpeg) return fail(req, 409, 'Install FFmpeg first: Settings → Models → Lotus Engines → FFmpeg (about 165 MB).');
              // 0.26: progress goes out as events ({ type: 'shelf', name, to, progress }) and the job can be stopped.
              const name = String(args.name ?? ''), to = String(args.to ?? '') as ShelfTarget;
              const ctl = new AbortController();
              shelfJobs.get(name)?.abort();
              shelfJobs.set(name, ctl);
              let sent = -1;
              const progress = (p: number) => { const pc = Math.round(p * 100); if (pc !== sent) { sent = pc; broadcast({ type: 'shelf', name, to, progress: p }); } };
              broadcast({ type: 'shelf', name, to, progress: 0 });
              try {
                const out = await shelf.convert({ ffmpeg, ffprobe: builtins.videoTool('ffprobe') }, name, to, ctl.signal, progress);
                broadcast({ type: 'shelf', name, to, done: true, out: out.name });
                return json(req, { result: out });
              } catch (e) {
                broadcast({ type: 'shelf', name, to, done: true, error: (e as Error).name === 'AbortError' ? 'stopped' : (e as Error).message });
                throw e;
              } finally { if (shelfJobs.get(name) === ctl) shelfJobs.delete(name); }
            }
            if (method === 'shelf_cancel') { const j = shelfJobs.get(String(args.name ?? '')); j?.abort(); return json(req, { result: !!j }); }
            if (method === 'notes_append') return json(req, { result: appendNote(o.studio, String(args.text ?? ''), args.file ? String(args.file) : undefined) });
            // 0.26: "Ask about my screen" on the island (the island hides itself first).
            if (method === 'screen_capture') { const s = await captureScreen(); return json(req, { result: { png: Buffer.from(s.png).toString('base64'), width: s.width, height: s.height } }); }
            if (method === 'calendar_fetch') return json(req, { result: { events: await fetchCalendar(String(args.url ?? ''), net) } });
            const sf = await safety.rpc(method, args);
            if (sf.found) return json(req, { result: sf.value ?? null });
            // 0.33: Chat's Run button on code blocks (the user pressed it, so nothing to approve).
            if (method === 'code_langs') return json(req, { result: await codeLangs() });
            if (method === 'code_run') {
              const lang = langOf(args.lang);
              if (!lang) return fail(req, 400, 'Lotus can run JavaScript, TypeScript, Python, Shell and PowerShell code.');
              const key = String(args.runId ?? ''), ctl = new AbortController();
              if (key) codeRuns.set(key, ctl);
              try {
                const r = await runCode({ code: String(args.code ?? ''), lang, studio: o.studio, online: args.online === true && !privacyOn(o.db), timeoutMs: typeof args.seconds === 'number' ? args.seconds * 1000 : undefined, signal: ctl.signal });
                return json(req, { result: { ...r, summary: runSummary(r), dir: join(o.studio, r.folder) } });
              } finally { if (key) codeRuns.delete(key); }
            }
            if (method === 'code_stop') { const c = codeRuns.get(String(args.runId ?? '')); c?.abort(); return json(req, { result: !!c }); }
            if (method === 'local_api_status') return json(req, { result: localApi.apply() });
            if (method === 'mcp_status') return json(req, { result: mcp.status() });
            // 0.33: what the MCP catalogue's servers need (npx from Node.js, uvx from uv).
            if (method === 'mcp_requirements') return json(req, { result: { node: !!Bun.which('npx'), uv: !!Bun.which('uvx') } });
            if (method === 'mcp_restart') return json(req, { result: await mcp.restart(optStr(args.id)) });
            if (method === 'mcp_tools') { await mcp.ready(); return json(req, { result: mcp.tools().map((t) => ({ name: t.name, label: t.label, description: t.description })) }); }
            const pr = await proRpc(licence, method, args);
            if (pr.found) {
              if (method !== 'pro_status') broadcast({ type: 'pro', status: pr.value });
              return json(req, { result: pr.value ?? null });
            }
            const vr = await videoRpc(video, method, args);
            if (vr.found) return json(req, { result: vr.value ?? null });
            const au = automationRpc(automations, method, args);
            if (au.found) return json(req, { result: au.value ?? null });
            const ph = await phoneRpc(phone, method, args);
            if (ph.found) return json(req, { result: ph.value ?? null });
            const bd = boardRpc(board, method, args);
            if (bd.found) return json(req, { result: (bd.value instanceof Promise ? await bd.value : bd.value) ?? null });
            const r = agentRpc(agent, o, method, args);
            if (r.value instanceof Promise) r.value = await r.value;
            if (!r.found) return fail(req, 404, `The core has no method called ${method}.`);
            return json(req, { result: r.value ?? null });
          }
          return json(req, { result: (await fn(o.db, args)) ?? null });
        }
        return fail(req, 404, 'Not found.');
      } catch (e) {
        const msg = e instanceof SyntaxError ? 'The request body is not valid JSON.' : (e as Error).message || String(e);
        log(`${req.method} ${url.pathname}: ${msg}`);
        return fail(req, e instanceof SyntaxError ? 400 : 500, msg);
      }
    },
    websocket: {
      open(ws) { sockets.add(ws); ws.send(JSON.stringify({ type: 'hello', version: VERSION })); },
      close(ws) { sockets.delete(ws); },
      message() { /* clients only listen */ },
    },
  });
  return Object.assign(server, { agent, builtins, board, licence, mcp, localApi, video, safety, automations, phone });
}
