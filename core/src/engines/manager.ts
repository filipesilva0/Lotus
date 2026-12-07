// Built-in engines (session 17, rebuild step 3): Lotus downloads, keeps and runs its own engines and
// models inside the Lotus Studio folder, so nothing else has to be installed.
//
//   Lotus Studio/
//     Engines/llama.cpp/<release>/…            llama-server (chat)
//     Engines/stable-diffusion.cpp/<release>/… sd-cli (images)
//     Engines/sherpa-onnx/<release>/…          sherpa-onnx-offline-tts, sherpa-onnx-offline (speech)
//     Engines/builtin.json                     which release of each is installed
//     Models/chat/<model>/…gguf                chat models (+ the vision projector they need)
//     Models/image/<folder>/…                  checkpoints, diffusion_models, text_encoders, vae, loras
//     Models/voice/<model>/…                   voices and dictation models
//     Models/models.json                       what is installed, and from where
//
// Every download is a job with progress, broadcast as { type: 'builtin', jobs, chat }. Nothing here
// claims success without the file on disk or the process answering.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join, relative } from 'node:path';
import type { Subprocess } from 'bun';
import { BUILTIN_ORDER, BuiltinId, exeName, parseReleases, pickRelease, releaseAccepted, RUNTIMES } from './assets';
import { download, DownloadError, findFile, folderBytes, listFiles, makeExecutable, removeTree, unpack, type FetchFn } from './files';
import { readMachine, type Machine } from './machine';
import { fitChatCtx, MB, memoryMb, planMoe, type ChatFit } from './chatFit';
import { readGgufInfo } from './gguf';
import { gpuMemory } from '../hardware';
import { ENGINE_KEY, guardEngine, releaseEngine } from './engineKey';
import { SttServers } from './sttServer';
import { newShareKey, readShare, SHARE_KEY, SHARE_PAUSE_NEEDED, shareAddresses, shareKeyOk, type ShareSettings, type ShareStatus } from './share';
import { GSV_KEY, installGsv, type GsvInstallDeps, type GsvSaved } from './gsvInstall';
import { Zonos } from './zonos';
import { builtinEngineOf, entryById, hfRepoOf, listQuants, parseCustomSource, pickGguf, profileForEntry, quantFolder, suggestQuant, type LibEntry, type ModelKind, type QuantOption } from '../../../src/models/library';

/** Every size of a Hugging Face GGUF model (0.28, hf_inspect). */
export interface HfInspect { repo: string; quants: QuantOption[]; mmprojBytes: number; vision: boolean; licence?: string; suggested?: string; noGguf: boolean; safetensors: boolean }
/** One Hugging Face search result (0.28, hf_search). */
export interface HfHit { repo: string; downloads: number; likes: number; vision: boolean; code: boolean }
import { sdcppHasRefs, sdcppHasVideo, sdcppVideoArgs, videoStepTotals, type VideoAttempt, type VideoFamily, type VideoFiles, type VideoRun } from '../../../src/models/videoModels';
import { freemem } from 'node:os';
import { IMAGE_TOOL_IDS, IMAGE_TOOLS, imageToolPath, type ImageToolId } from '../../../src/images/tools';
import { VOICE_TOOL_IDS, VOICE_TOOLS, type VoiceToolId } from '../../../src/voice/tools';
import { parseTurns, type SpeakerTurn } from '../../../src/voice/studio2';
import { guideOnCpu, sdcppGuideCpu, sdcppHasGuides } from '../../../src/images/guides';
import { missingFor, sdcppArgs, sdcppHasMask, sdcppHasUpscale, sdcppProgress, sdcppSeamless, sdcppStepReader, sizeFor, type ImageFolder, type Slot, type ImageProfile, type LoraUse, type SdRun } from '../../../src/models/imageProfiles';

export const ENGINE_DIR: Record<BuiltinId, string> = { llama: 'llama.cpp', sd: 'stable-diffusion.cpp', sherpa: 'sherpa-onnx', ffmpeg: 'ffmpeg', zonos: 'zonos3' };
export const IMAGE_FOLDERS: ImageFolder[] = ['checkpoints', 'diffusion_models', 'text_encoders', 'vae', 'loras', 'controlnet'];
export const PROFILES_KEY = 'lotus.imageProfiles.v1';

/**
 * 0.21.0: the message when llama.cpp stopped because it doesn't know the model's design yet ("unknown
 * model architecture: 'inkling2_loop'"), which happens with brand-new models such as Inkling 2 Mini.
 */
export function engineTooOld(log: string, title: string, tag?: string): string | null {
  const m = /unknown (?:model )?architecture:? '?([\w.-]+)'?/i.exec(log);
  if (!m) return null;
  return `${title} needs a newer llama.cpp than the one installed${tag ? ` (${tag})` : ''}: this version doesn't know its design (${m[1]}). `
    + 'Click Update in Settings → Models (Lotus Engines). If no newer version is offered, llama.cpp doesn\'t run this model yet; new models usually arrive within days.';
}

export interface EngineRecord { tag: string; flavour: string; dir: string; exes: Record<string, string>; installedAt: number }
export interface InstalledModel {
  id: string; kind: ModelKind; title: string;
  /** Paths relative to Lotus Studio/Models. */
  files: string[];
  /** Chat: the main GGUF and its vision projector. */
  gguf?: string; mmproj?: string;
  /** Voice: the model folder. */
  dir?: string;
  entryId?: string; custom?: boolean; source?: string;
  bytes: number; at: number;
}
export type JobState = 'running' | 'done' | 'error' | 'stopped';
export interface Job { id: string; kind: 'engine' | 'model'; target: string; label: string; state: JobState; done: number; total: number; step: string; error?: string; started: number }

export interface ChatServer {
  state: 'stopped' | 'starting' | 'ready' | 'error'; model?: string; url?: string; error?: string; port?: number; ctx?: number;
  /** The context was sized to free memory (Auto), or grown because a conversation needed more. */
  auto?: boolean; grown?: boolean;
  /** How the context was sized (shown in Settings). */
  fit?: ChatFit;
  /** Estimated memory this server holds, in MB. */
  memMb?: number;
  /** 0.42: this is the server shared with the network (Settings → Models → Share chat with my network). */
  shared?: boolean;
}

/** 0.42: what the shared server was started with (the key stays in the core, never in events or logs). */
interface SharedCfg { model: string; port: number; ctx: number; key: string }
const sameCfg = (a: SharedCfg | null, b: SharedCfg) => !!a && a.model === b.model && a.port === b.port && a.ctx === b.ctx && a.key === b.key;
/** Waits after the shared engine stopped on its own before starting it again: 2 s, then longer, at most a minute. */
const SHARE_BACKOFF = [2000, 5000, 15_000, 30_000, 60_000];

/**
 * llama-server couldn't listen because the port is taken. (Lotus doesn't try the port itself first:
 * listening on the network from lotusd would make Windows Firewall ask about lotusd too.)
 */
export const portTaken = (log: string) => /couldn'?t bind|address already in use|EADDRINUSE|port \d+ in use|Is port \d+ in use/i.test(log);

/**
 * Smallest context the built-in chat engine starts with: Lotus's system prompt and tool list alone are
 * about 5,000 tokens, so 4,096 (what the scaler picked on a 16 GB Mac) failed every message (0.10.5).
 */
export const MIN_CHAT_CTX = 8192;
export const MAX_CHAT_CTX = 65536;

interface Deps {
  studio: string;
  broadcast: (e: Record<string, unknown>) => void;
  kvGet: (k: string) => string | null;
  kvSet: (k: string, v: string) => void;
  fetch?: FetchFn;
  log?: (m: string) => void;
  /** Tests: a fixed machine and where to look for releases. */
  machine?: () => Promise<Machine>;
  /** Tests: a fixed video-memory reading. */
  gpuMemory?: () => Promise<{ usedMb: number; totalMb: number } | null>;
  githubApi?: string;
  hfBase?: string;
  /** Tests: where an ffmpeg already on the computer is (null = none). */
  systemTool?: (name: 'ffmpeg' | 'ffprobe') => string | null;
  /** Tests: free computer memory in GB. */
  freeRamGb?: () => number;
  /** Tests: GPT-SoVITS's unpacking and free space. */
  gsv?: Partial<Pick<GsvInstallDeps, 'unpack7z' | 'free' | 'sevenZr'>>;
}

const now = () => Date.now();
const readJson = <T>(p: string, d: T): T => { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return d; } };
const writeJson = (p: string, v: unknown) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2)); };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'model';

export async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const s = createServer();
    s.unref();
    s.on('error', fail);
    s.listen(0, '127.0.0.1', () => { const a = s.address(); const p = typeof a === 'object' && a ? a.port : 0; s.close(() => done(p)); });
  });
}

/** Reads sherpa-onnx's recognition result: the last JSON object with a "text", else the last plain line. */
export function parseSherpaText(out: string): string {
  const objs = out.match(/\{[^{}]*"text"\s*:\s*"(?:[^"\\]|\\.)*"[^{}]*\}/g);
  if (objs?.length) { try { return String((JSON.parse(objs[objs.length - 1]) as { text?: string }).text ?? '').trim(); } catch { /* fall through */ } }
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(Elapsed|Real time|RTF|num threads|Creating|Started|Done|----|\/|[A-Z]:\\)/i.test(l) && !l.includes('.onnx') && !l.endsWith('.wav'));
  return lines[lines.length - 1] ?? '';
}

let acp: Promise<number> | null = null;
/** The Windows "ANSI" code page programs with a plain main() see their arguments in (1252 in Portugal). */
export function windowsAnsiCodePage(): Promise<number> {
  acp ??= (async () => {
    try {
      const p = Bun.spawn(['reg', 'query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { stdout: 'pipe', stderr: 'ignore', windowsHide: true });
      const out = await new Response(p.stdout).text();
      const m = /ACP\s+REG_SZ\s+(\d+)/i.exec(out);
      return m ? Number(m[1]) : 1252;
    } catch { return 1252; }
  })();
  return acp;
}

const shortPaths = new Map<string, Promise<string>>();
/**
 * Windows: the 8.3 short form of a folder (no spaces or accents, e.g. C:\Users\Ana\DOCUME~1\LOTUSS~1\…),
 * for programs that mishandle such paths (espeak-ng inside sherpa-onnx, 0.9.1). Falls back to the
 * path itself when short names are turned off on that drive.
 */
export function windowsShortPath(path: string): Promise<string> {
  if (!needsShortPath(path)) return Promise.resolve(path);
  let hit = shortPaths.get(path);
  if (!hit) {
    hit = (async () => {
      try {
        const ps = `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${path.replace(/'/g, "''")}').ShortPath`;
        const p = Bun.spawn(['powershell', '-NoProfile', '-NonInteractive', '-Command', ps], { stdout: 'pipe', stderr: 'ignore', windowsHide: true });
        const out = (await new Response(p.stdout).text()).trim();
        return out && !needsShortPath(out) ? out : path;
      } catch { return path; }
    })();
    shortPaths.set(path, hit);
  }
  return hit;
}
export const needsShortPath = (p: string) => /[^\x21-\x7e]/.test(p);

/**
 * A plain explanation when sd-cli stopped for lack of video memory, with the numbers it reported, or
 * null when the log shows some other failure. (0.9.1 said "ran out of memory" for any log with
 * "failed to allocate" and gave no numbers, so a wrong setting looked like a too-small card.)
 */
export function sdcppMemoryError(log: string, vramGb = 0): string | null {
  if (!/cannot make enough memory available|out of memory|outofmemory|insufficient memory|failed to allocate/i.test(log)) return null;
  const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;
  const need = [...log.matchAll(/need ([\d.]+) MB device[^\n]*?available ([\d.]+) MB device/gi)].pop();
  const total = Number(/total ([\d.]+) MB/i.exec(log)?.[1]) || vramGb * 1024;
  if (need) {
    const want = Number(need[1]), free = Number(need[2]);
    if (free < 1) return 'The graphics card had no free memory left, so no image was made. Another program is holding it (Ollama, ComfyUI, a game or a browser tab). Close it, or wait a few minutes for Ollama to unload its model, and try again.';
    return `The image needed ${gb(want)} of video memory to work in, but only ${gb(free)}${total ? ` of the card's ${gb(total)}` : ''} was free. Close programs that use the graphics card, or try a smaller size or one image at a time.`;
  }
  if (/kIOGPU|ggml_metal|insufficient memory/i.test(log)) return 'The Mac ran out of graphics memory making this image, even with the chat model unloaded and the image decoded in tiles. Close other heavy apps, or try a smaller size, one image at a time, or a smaller model.';
  return 'The graphics card ran out of memory making this image. Try a smaller size, one image at a time, or a smaller model.';
}

/** The lines of a tool's output that say what went wrong (sherpa-onnx prints the cause before its last line). */
export function failureLines(output: string, max = 4): string {
  // Leave out sherpa-onnx's echo of its own command line (older builds, or --print-args ignored).
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).filter((l) => !/sherpa-onnx[\w-]*(\.exe)?['"]?\s+['"]?--/i.test(l) && !/parse-options\.cc:Read:/.test(l));
  const useful = lines.filter((l) => /error|fail|unable|cannot|can't|not found|does not exist|invalid|deprecated|unknown|skip/i.test(l));
  const pick = [...new Set((useful.length ? useful : lines).slice(-max))];
  // sherpa-onnx prefixes its messages with the build machine's source path; keep only the message.
  return pick.map((l) => l.replace(/^[A-Z]:\\a\\sherpa-onnx\\\S+?:\w+:\d+\s*/, '').replace(/^\/\S+\/sherpa-onnx\/csrc\/\S+?:\w+:\d+\s*/, '')).join(' ').slice(0, 500);
}

/**
 * Text for a command-line argument that a Windows program reads as bytes in code page `cp` and then
 * decodes as UTF-8: the UTF-8 bytes, read as that single-byte code page. With the UTF-8 code page
 * (65001) or text that is plain ASCII, the text is returned as it is.
 */
export function argForAnsi(text: string, cp: number): string {
  if (cp === 65001 || /^[\x00-\x7f]*$/.test(text)) return text;
  if (cp !== 1252 && cp !== 28591) return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x00-\x7f]/g, ' ');
  let out = '';
  for (const b of new TextEncoder().encode(text)) out += b >= 0x80 && b <= 0x9f && cp === 1252 ? CP1252_HIGH[b - 0x80] : String.fromCharCode(b);
  return out;
}

/** Windows-1252 bytes 0x80–0x9F as Unicode (the five unused bytes map to the C1 characters, as Windows does). */
const CP1252_HIGH = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';

export class Builtins {
  private jobs = new Map<string, Job>();
  private ctrls = new Map<string, AbortController>();
  private seq = 0;
  private chat: ChatServer = { state: 'stopped' };
  private chatProc: Subprocess | null = null;
  private chatStarting: Promise<string> | null = null;
  /**
   * 0.29 Compare: a second llama-server for the second model when two built-in models answer at once.
   * Only started when both fit in video memory; it stops when the comparison ends (or the main one stops).
   */
  private side: { model: string; url: string; ctx: number; memMb: number; proc: Subprocess } | null = null;
  /** The main server was started small so a second model fits next to it; the next Auto chat sizes it again. */
  private pairSized = false;
  private releaseCache = new Map<BuiltinId, { at: number; data: ReturnType<typeof parseReleases> }>();
  private imageBusy = false;
  /**
   * 0.42 Share chat with my network: the running shared server's settings, and its supervision (paused
   * while images are made, restarts after it stopped on its own, the last error).
   */
  private sharedCfg: SharedCfg | null = null;
  private shareRun: { paused: boolean; resumed: Promise<void>; resume: () => void; timer: ReturnType<typeof setTimeout> | null; tries: number; restarts: number; error?: string } = { paused: false, resumed: Promise.resolve(), resume: () => undefined, timer: null, tries: 0, restarts: 0 };

  constructor(private d: Deps) {}

  // ── Paths ────────────────────────────────────────────────────────────
  get enginesDir() { return join(this.d.studio, 'Engines'); }
  get modelsDir() { return join(this.d.studio, 'Models'); }
  private stateFile() { return join(this.enginesDir, 'builtin.json'); }
  private manifestFile() { return join(this.modelsDir, 'models.json'); }
  imagePath = (folder: ImageFolder, file: string) => join(this.modelsDir, 'image', folder, file);

  private engines(): Partial<Record<BuiltinId, EngineRecord>> { return readJson(this.stateFile(), {}); }
  private manifest(): Record<string, InstalledModel> { return readJson<{ installed?: Record<string, InstalledModel> }>(this.manifestFile(), {}).installed ?? {}; }
  private saveManifest(m: Record<string, InstalledModel>) { writeJson(this.manifestFile(), { version: 1, installed: m }); }

  machine(): Promise<Machine> { return this.d.machine ? this.d.machine() : readMachine(); }

  /** Creates the folder layout so the user can find (and drop files into) it from the start. */
  ensureFolders() {
    for (const f of IMAGE_FOLDERS) mkdirSync(join(this.modelsDir, 'image', f), { recursive: true });
    for (const f of ['chat', 'voice']) mkdirSync(join(this.modelsDir, f), { recursive: true });
    mkdirSync(this.enginesDir, { recursive: true });
  }

  // ── Status ───────────────────────────────────────────────────────────
  engineInfo(id: BuiltinId) {
    const r = this.engines()[id];
    const present = !!r && Object.values(r.exes).every((p) => existsSync(p));
    // An installed release Lotus can't use (sherpa-onnx 2.x) counts as not installed, with a note, so
    // the Models page offers Update and the first-run guide fetches the right one.
    const outdated = present && !releaseAccepted(id, r!.tag);
    // FFmpeg (0.21) that came with the computer works too: say so instead of "Not installed".
    const system = id === 'ffmpeg' && !present && !!this.videoTool('ffmpeg');
    return { id, name: RUNTIMES[id].name, role: RUNTIMES[id].role, licence: RUNTIMES[id].licence, installed: present && !outdated, outdated, note: outdated ? RUNTIMES[id].pinNote ?? null : system ? 'Using the FFmpeg already on this computer' : null, version: r?.tag ?? null, flavour: r?.flavour ?? null, folder: join(this.enginesDir, ENGINE_DIR[id]) };
  }

  status() {
    return {
      engines: BUILTIN_ORDER.map((id) => this.engineInfo(id)),
      jobs: [...this.jobs.values()].sort((a, b) => b.started - a.started).slice(0, 20),
      chat: this.chat,
      studio: this.d.studio,
      modelsDir: this.modelsDir,
    };
  }

  private emit() { this.d.broadcast({ type: 'builtin', jobs: [...this.jobs.values()].sort((a, b) => b.started - a.started).slice(0, 20), chat: this.chat }); }

  private startJob(kind: Job['kind'], target: string, label: string, work: (job: Job, signal: AbortSignal) => Promise<void>): string {
    const running = [...this.jobs.values()].find((j) => j.target === target && j.state === 'running');
    if (running) return running.id;
    const job: Job = { id: `job${++this.seq}-${now().toString(36)}`, kind, target, label, state: 'running', done: 0, total: 0, step: 'Starting…', started: now() };
    const ctrl = new AbortController();
    this.jobs.set(job.id, job);
    this.ctrls.set(job.id, ctrl);
    this.emit();
    void (async () => {
      try { await work(job, ctrl.signal); job.state = 'done'; job.step = 'Done'; }
      catch (e) {
        if (ctrl.signal.aborted || (e as Error)?.name === 'AbortError') { job.state = 'stopped'; job.step = 'Stopped'; }
        else { job.state = 'error'; job.error = (e as Error)?.message || String(e); job.step = 'Failed'; this.d.log?.(`builtin ${target}: ${job.error}`); }
      } finally { this.ctrls.delete(job.id); this.emit(); }
    })();
    return job.id;
  }

  cancel(jobId: string) { this.ctrls.get(jobId)?.abort(); return true; }

  /** Waits for a job to finish (tests and the first-run guide's "install everything" step). */
  async wait(jobId: string, ms = 600_000): Promise<Job | undefined> {
    const t0 = now();
    for (;;) {
      const j = this.jobs.get(jobId);
      if (!j || j.state !== 'running' || now() - t0 > ms) return j;
      await Bun.sleep(50);
    }
  }

  private progress(job: Job) {
    let last = 0;
    return (p: { done: number; total: number }) => { job.done = p.done; job.total = p.total; if (now() - last > 400) { last = now(); this.emit(); } };
  }

  // ── Engines ──────────────────────────────────────────────────────────
  private async releases(id: BuiltinId, signal?: AbortSignal) {
    const hit = this.releaseCache.get(id);
    if (hit && now() - hit.at < 10 * 60_000) return hit.data;
    const api = this.d.githubApi ?? 'https://api.github.com';
    const f = this.d.fetch ?? fetch;
    let r: Response;
    try { r = await f(`${api}/repos/${RUNTIMES[id].repo}/releases?per_page=20`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Lotus (local AI studio)' }, signal }); }
    catch (e) { if (signal?.aborted) throw e; throw new DownloadError(`Couldn't reach GitHub to find ${RUNTIMES[id].name}. Check the internet connection and try again.`); }
    if (r.status === 403 || r.status === 429) throw new DownloadError('GitHub is limiting requests from this network right now. Wait a few minutes and try again.');
    if (!r.ok) throw new DownloadError(`GitHub answered HTTP ${r.status} when Lotus asked for ${RUNTIMES[id].name}'s releases.`);
    const data = parseReleases(await r.json());
    // A pinned engine whose last usable release has dropped out of the newest 20: fetch it by name.
    const fb = RUNTIMES[id].fallbackTag;
    if (fb && !data.some((x) => releaseAccepted(id, x.tag) && x.assets.length)) {
      try {
        const t = await f(`${api}/repos/${RUNTIMES[id].repo}/releases/tags/${fb}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Lotus (local AI studio)' }, signal });
        if (t.ok) data.push(...parseReleases([await t.json()]));
      } catch (e) { if (signal?.aborted) throw e; }
    }
    this.releaseCache.set(id, { at: now(), data });
    return data;
  }

  installEngine(id: BuiltinId): string {
    const spec = RUNTIMES[id];
    return this.startJob('engine', `engine:${id}`, spec.name, async (job, signal) => {
      job.step = 'Checking this computer…'; this.emit();
      const m = await this.machine();
      job.step = 'Finding the latest release…'; this.emit();
      const found = pickRelease(id, await this.releases(id, signal), m);
      if (!found && id === 'ffmpeg') throw new Error(m.os === 'macos' ? 'FFmpeg has no ready-made build for Macs here. Install it with Homebrew (brew install ffmpeg) and Lotus will use it.' : `FFmpeg has no ready-made build for ${m.os} on ${m.arch}. Install FFmpeg yourself and Lotus will use it.`);
      if (!found && id === 'zonos') throw new Error('ZONOS3 runs on Windows PCs for now (Lotus builds it for Windows only). Use the other voices on this computer.');
      if (!found) throw new Error(`${spec.name} has no ready-made build for ${m.os === 'macos' ? 'this Mac' : `${m.os} on ${m.arch}`}. Use ${id === 'llama' ? 'Ollama' : id === 'sd' ? 'ComfyUI' : 'Voicebox'} instead (Settings → Engines).`);
      const { release, pick } = found;
      const root = join(this.enginesDir, ENGINE_DIR[id]);
      const target = join(root, release.tag.replace(/[^\w.-]/g, '_'));
      const dl = join(root, '_downloads');
      const assets = [pick.main, ...pick.extra];
      const total = assets.reduce((s, a) => s + a.size, 0);
      let before = 0;
      const files: string[] = [];
      for (const a of assets) {
        job.step = `Downloading ${a.name}`; this.emit();
        const base = before;
        files.push(await download(a.url, join(dl, a.name), { fetch: this.d.fetch, signal, expect: a.size || undefined, onProgress: (p) => this.progress(job)({ done: base + p.done, total: total || p.total }) }));
        before += a.size;
      }
      job.step = 'Unpacking…'; this.emit();
      removeTree(target);
      await unpack(files[0], target);
      const exes: Record<string, string> = {};
      for (const names of spec.exes) {
        const found2 = findFile(target, names.map((n) => exeName(n, m.os)));
        if (!found2) throw new Error(`The ${spec.name} download didn't contain ${names[0]}. Lotus left it in ${target} so you can look.`);
        makeExecutable(found2);
        exes[names[0]] = found2;
      }
      // CUDA runtime libraries go next to the programs so Windows finds them.
      const exeDir = dirname(Object.values(exes)[0]);
      for (const extra of files.slice(1)) await unpack(extra, exeDir);
      const state = this.engines();
      const old = state[id];
      state[id] = { tag: release.tag, flavour: pick.flavour, dir: target, exes, installedAt: now() };
      writeJson(this.stateFile(), state);
      if (old && old.dir !== target) removeTree(old.dir);
      for (const f of files) { try { rmSync(f, { force: true }); } catch { /* keep */ } }
      job.step = `${spec.name} ${release.tag} (${pick.flavour})`;
    });
  }

  removeEngine(id: BuiltinId) {
    if (id === 'llama' && this.shareSettings()) throw new Error('Lotus is sharing chat with your network using llama.cpp. Turn sharing off in Settings → Models first.');
    if (id === 'llama') this.stopChat();
    if (id === 'zonos') this.zonos.stop();
    const state = this.engines();
    const r = state[id];
    if (r) removeTree(join(this.enginesDir, ENGINE_DIR[id]));
    delete state[id];
    writeJson(this.stateFile(), state);
    this.emit();
    return true;
  }

  // ── GPT-SoVITS (0.22: one click, Windows) ─────────────────────────────
  get gsvDir() { return join(this.enginesDir, 'GPT-SoVITS'); }
  get fetchFn() { return this.d.fetch; }
  get hfBase() { return this.d.hfBase; }

  /** Downloads and unpacks GPT-SoVITS's Windows package (gsvInstall.ts) as a job with progress. */
  installGptSovits(stopServer: () => void): string {
    return this.startJob('engine', 'gptsovits', 'GPT-SoVITS', async (job, signal) => {
      const r = await installGsv({
        root: this.gsvDir, machine: await this.machine(), fetch: this.d.fetch, hfBase: this.d.hfBase, signal,
        step: (st) => { job.step = st; this.emit(); }, progress: this.progress(job),
        kvGet: this.d.kvGet, kvSet: this.d.kvSet, stopServer, ...this.d.gsv,
      });
      job.step = `GPT-SoVITS ${r.version}`;
    });
  }

  /** Removes the GPT-SoVITS Lotus installed (a folder the user picked is only forgotten, never deleted). */
  removeGptSovits(stopServer: () => void) {
    let saved: GsvSaved = {};
    try { saved = JSON.parse(this.d.kvGet(GSV_KEY) || '{}') as GsvSaved; } catch { /* none */ }
    stopServer();
    if (saved.managed) removeTree(this.gsvDir);
    this.d.kvSet(GSV_KEY, '{}');
    this.emit();
    return true;
  }

  /**
   * 0.21: ffmpeg or ffprobe for video work: Lotus's own download first, else one already on this
   * computer (Homebrew on a Mac, a package on Linux, or one the user installed on Windows).
   */
  videoTool(name: 'ffmpeg' | 'ffprobe'): string | null {
    const p = this.engines().ffmpeg?.exes[name];
    if (p && existsSync(p)) return p;
    return this.d.systemTool ? this.d.systemTool(name) : (Bun.which(name) ?? (process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'].map((d) => join(d, name)).find((f) => existsSync(f)) ?? null : null));
  }

  private exe(id: BuiltinId, name: string): string {
    const r = this.engines()[id];
    const p = r?.exes[name];
    if (!p || !existsSync(p)) throw new Error(`${RUNTIMES[id].name} isn't installed yet. Install it in Settings → Models (Engines), or let Lotus install it from the first-run guide.`);
    if (!releaseAccepted(id, r!.tag)) throw new Error(`${RUNTIMES[id].name} ${r!.tag} is installed, but ${RUNTIMES[id].pinNote ?? 'Lotus needs another version.'} Click Update in Settings → Models (Lotus Engines).`);
    return p;
  }

  // ── Models ───────────────────────────────────────────────────────────
  installed(): InstalledModel[] {
    const m = this.manifest();
    // Drop records whose files were deleted outside Lotus.
    return Object.values(m).filter((x) => x.files.every((f) => existsSync(join(this.modelsDir, f))));
  }

  /** Image files on disk per folder (for setups), including files the user dropped in by hand. */
  imageFiles(): Record<ImageFolder, { file: string; bytes: number }[]> {
    const out = {} as Record<ImageFolder, { file: string; bytes: number }[]>;
    for (const f of IMAGE_FOLDERS) {
      const dir = join(this.modelsDir, 'image', f);
      out[f] = listFiles(dir, /\.(safetensors|gguf|ckpt|pt|pth|bin|sft)$/i, 2).map((p) => ({ file: relative(dir, p).replace(/\\/g, '/'), bytes: (() => { try { return statSync(p).size; } catch { return 0; } })() })).sort((a, b) => a.file.localeCompare(b.file));
    }
    return out;
  }

  private record(m: InstalledModel) {
    const all = this.manifest();
    all[m.id] = m;
    this.saveManifest(all);
  }

  /** Adds the catalog image model's setup (profile) if the user has none for it yet. */
  private addProfile(e: LibEntry) {
    const p = profileForEntry(e);
    if (!p) return;
    let list: ImageProfile[] = [];
    try { list = JSON.parse(this.d.kvGet(PROFILES_KEY) || '[]'); } catch { list = []; }
    if (!Array.isArray(list)) list = [];
    if (list.some((x) => x.id === p.id)) return;
    this.d.kvSet(PROFILES_KEY, JSON.stringify([...list, p]));
  }

  /** A Hugging Face repo's files (and folders, marked `dir`) at its top level or in one folder. */
  private async hfFiles(repo: string, signal: AbortSignal, folder?: string): Promise<{ path: string; size?: number; dir?: boolean }[]> {
    const base = this.d.hfBase ?? 'https://huggingface.co';
    const f = this.d.fetch ?? fetch;
    let r: Response;
    try { r = await f(`${base}/api/models/${repo}/tree/main${folder ? `/${folder.split('/').map(encodeURIComponent).join('/')}` : ''}`, { headers: { 'user-agent': 'Lotus (local AI studio)' }, signal }); }
    catch (e) { if (signal.aborted) throw e; throw new DownloadError('Couldn\'t reach Hugging Face. Check the internet connection and try again.'); }
    if (r.status === 404 || r.status === 401) throw new DownloadError(`Hugging Face has no public model called ${repo}. Check the name (owner/model).`);
    if (!r.ok) throw new DownloadError(`Hugging Face answered HTTP ${r.status} for ${repo}.`);
    const j = (await r.json()) as { path?: string; size?: number; type?: string }[];
    return (Array.isArray(j) ? j : []).filter((x) => x.path).map((x) => (x.type === 'directory' ? { path: String(x.path), dir: true } : { path: String(x.path), size: Number(x.size) || undefined }));
  }

  /**
   * 0.28: every size of a Hugging Face GGUF model, before anything is downloaded (Models → Choose a size).
   * `source` is anything people paste: owner/model, hf.co/…, the model's page or a file's page.
   */
  async inspectHf(source: string, signal: AbortSignal = AbortSignal.timeout(20_000)): Promise<HfInspect> {
    const ref = hfRepoOf(source);
    if (!ref) throw new DownloadError('Paste a Hugging Face model: its page link, or owner/model.');
    const base = this.d.hfBase ?? 'https://huggingface.co';
    const f = this.d.fetch ?? fetch;
    const headers = { 'user-agent': 'Lotus (local AI studio)' };
    let r: Response;
    try { r = await f(`${base}/api/models/${ref.repo}/tree/main?recursive=true`, { headers, signal }); }
    catch { throw new DownloadError('Couldn\'t reach Hugging Face. Check the internet connection and try again.'); }
    if (r.status === 404 || r.status === 401) throw new DownloadError(`Hugging Face has no public model called ${ref.repo}. Check the name (owner/model).`);
    if (!r.ok) throw new DownloadError(`Hugging Face answered HTTP ${r.status} for ${ref.repo}.`);
    const raw = (await r.json()) as { path?: string; size?: number; type?: string; lfs?: { size?: number } }[];
    const files = (Array.isArray(raw) ? raw : []).filter((x) => x.path && x.type !== 'directory').map((x) => ({ path: String(x.path), size: Number(x.lfs?.size ?? x.size) || 0 }));
    const { quants, mmprojBytes } = listQuants(files);
    let licence: string | undefined, tags: string[] = [];
    try {
      const m = await f(`${base}/api/models/${ref.repo}`, { headers, signal });
      if (m.ok) { const j = (await m.json()) as { tags?: string[]; cardData?: { license?: string } }; tags = Array.isArray(j.tags) ? j.tags.map(String) : []; licence = j.cardData?.license ?? tags.find((x) => x.startsWith('license:'))?.slice(8); }
    } catch { /* the sizes are what matters */ }
    const machine = await this.machine().catch(() => null);
    const safetensors = !quants.length && files.some((x) => /\.safetensors$/i.test(x.path));
    return { repo: ref.repo, quants, mmprojBytes, vision: mmprojBytes > 0, licence, suggested: ref.quant && quants.some((q) => q.quant === ref.quant) ? ref.quant : suggestQuant(quants, mmprojBytes, machine), noGguf: !quants.length, safetensors };
  }

  /** 0.28: GGUF models on Hugging Face matching a search, most downloaded first. */
  async searchHf(q: string, signal: AbortSignal = AbortSignal.timeout(20_000)): Promise<HfHit[]> {
    const query = q.trim().slice(0, 100);
    if (!query) return [];
    const base = this.d.hfBase ?? 'https://huggingface.co';
    const f = this.d.fetch ?? fetch;
    let r: Response;
    try { r = await f(`${base}/api/models?search=${encodeURIComponent(query)}&filter=gguf&sort=downloads&direction=-1&limit=24`, { headers: { 'user-agent': 'Lotus (local AI studio)' }, signal }); }
    catch { throw new DownloadError('Couldn\'t reach Hugging Face. Check the internet connection and try again.'); }
    if (!r.ok) throw new DownloadError(`Hugging Face search answered HTTP ${r.status}.`);
    const j = (await r.json()) as { id?: string; modelId?: string; downloads?: number; likes?: number; tags?: string[]; pipeline_tag?: string }[];
    return (Array.isArray(j) ? j : []).filter((x) => x.id || x.modelId).map((x) => {
      const repo = String(x.id ?? x.modelId);
      const tags = Array.isArray(x.tags) ? x.tags.map(String) : [];
      return { repo, downloads: Number(x.downloads) || 0, likes: Number(x.likes) || 0,
        vision: x.pipeline_tag === 'image-text-to-text' || tags.some((t) => /^(vision|multimodal|image-text-to-text)$/i.test(t)),
        code: /cod(e|er|ing)|devstral|starcoder/i.test(repo) || tags.includes('code') };
    });
  }

  private async fetchGguf(job: Job, signal: AbortSignal, repo: string, quant: string, mmproj: string | undefined, folder: string) {
    job.step = `Looking up ${repo}…`; this.emit();
    const top = await this.hfFiles(repo, signal);
    let list = top.filter((x) => !x.dir);
    let pick = pickGguf(list, quant, mmproj);
    // Big models are split into parts inside a folder named for the quantisation (Q4_K_M/…-00001-of-00003.gguf).
    const sub = pick.model ? undefined : quantFolder(top, quant);
    if (sub) { list = [...list, ...(await this.hfFiles(repo, signal, sub)).filter((x) => !x.dir)]; pick = pickGguf(list, quant, mmproj); }
    if (!pick.model) throw new DownloadError(`${repo} has no ${quant} GGUF file. Try another quantisation, e.g. ${repo}:Q4_K_M.`);
    const base = this.d.hfBase ?? 'https://huggingface.co';
    const parts = [...(pick.parts ?? [pick.model]), ...(pick.mmproj ? [pick.mmproj] : [])];
    const total = parts.reduce((s, p) => s + (p.size ?? 0), 0);
    let before = 0;
    const out: string[] = [];
    for (const p of parts) {
      const rel = `chat/${folder}/${basename(p.path)}`;
      job.step = `Downloading ${basename(p.path)}`; this.emit();
      const b = before;
      await download(`${base}/${repo}/resolve/main/${p.path}`, join(this.modelsDir, rel), { fetch: this.d.fetch, signal, expect: p.size, onProgress: (x) => this.progress(job)({ done: b + x.done, total: total || x.total }) });
      before += p.size ?? 0;
      out.push(rel);
    }
    return { gguf: out[0], mmproj: pick.mmproj ? out[out.length - 1] : undefined, files: out };
  }

  installModel(id: string): string {
    const e = entryById(id);
    if (!e?.builtin) throw new Error(`Lotus can't download ${id} itself. Pick it with its own engine (Ollama, ComfyUI or Voicebox).`);
    return this.startJob('model', `model:${id}`, e.title, async (job, signal) => {
      if (e.builtin!.gguf) {
        const g = e.builtin!.gguf;
        const r = await this.fetchGguf(job, signal, g.repo, g.quant, g.mmproj, slug(e.id));
        this.record({ id: e.id, kind: e.kind, title: e.title, files: r.files, gguf: r.gguf, mmproj: r.mmproj, entryId: e.id, source: g.repo, bytes: r.files.reduce((s, f) => s + (statSync(join(this.modelsDir, f)).size || 0), 0), at: now() });
        return;
      }
      const files = e.builtin!.files ?? [];
      const total = files.reduce((s, f) => s + f.gb * 1e9, 0);
      let before = 0;
      const kept: string[] = [];
      let dir: string | undefined;
      for (const f of files) {
        const b = before;
        const onProgress = (x: { done: number; total: number }) => this.progress(job)({ done: b + x.done, total: Math.max(total, b + x.total) });
        if (f.hfFolder) {
          // 0.44: a whole folder of a Hugging Face repo (ZONOS3-Mini's default voices), subfolders included.
          job.step = `Downloading ${e.title}`; this.emit();
          const walk = async (folder: string): Promise<{ path: string; size?: number }[]> => {
            const out: { path: string; size?: number }[] = [];
            for (const x of await this.hfFiles(f.hfFolder!.repo, signal, folder)) out.push(...(x.dir ? await walk(x.path) : [x]));
            return out;
          };
          const all = await walk(f.hfFolder.folder);
          if (!all.length) throw new DownloadError(`Hugging Face lists no files in ${f.hfFolder.repo}/${f.hfFolder.folder}.`);
          for (const x of all) {
            const rel = x.path.slice(f.hfFolder.folder.length).replace(/^\/+/, '');
            const url = `${this.d.hfBase ?? 'https://huggingface.co'}/${f.hfFolder.repo}/resolve/main/${x.path.split('/').map(encodeURIComponent).join('/')}`;
            await download(url, join(this.modelsDir, f.path, rel), { fetch: this.d.fetch, signal, expect: x.size });
          }
          kept.push(f.path);
        } else if (f.archive) {
          const folder = join(this.modelsDir, f.path);
          dir = f.path;
          if (existsSync(folder) && listFiles(folder, /\.onnx$/i, 3).length) { kept.push(f.path); before += f.gb * 1e9; continue; }
          const ext = /\.tar\.bz2$/i.test(f.url) ? '.tar.bz2' : /\.zip$/i.test(f.url) ? '.zip' : '.tar.gz';
          const tmp = join(this.modelsDir, '_downloads', `${basename(f.path)}${ext}`);
          job.step = `Downloading ${e.title}`; this.emit();
          await download(f.url, tmp, { fetch: this.d.fetch, signal, onProgress });
          job.step = 'Unpacking…'; this.emit();
          removeTree(folder);
          await unpack(tmp, folder);
          try { rmSync(tmp, { force: true }); } catch { /* keep */ }
          kept.push(f.path);
        } else {
          job.step = `Downloading ${basename(f.path)}`; this.emit();
          await download(f.url, join(this.modelsDir, f.path), { fetch: this.d.fetch, signal, onProgress });
          kept.push(f.path);
        }
        before += f.gb * 1e9;
      }
      const bytes = kept.reduce((s, p) => { const full = join(this.modelsDir, p); try { return s + (statSync(full).isDirectory() ? folderBytes(full) : statSync(full).size); } catch { return s; } }, 0);
      this.record({ id: e.id, kind: e.kind, title: e.title, files: kept, dir, entryId: e.id, bytes, at: now() });
      if (e.kind === 'image') this.addProfile(e);
    });
  }

  /**
   * A model that isn't in the catalog: a Hugging Face GGUF repo (chat), or a link to one file.
   * Image files go to the folder the user picked (checkpoints, vae, loras…).
   */
  installCustom(a: { source: string; kind: ModelKind; folder?: ImageFolder; title?: string }): string {
    const src = parseCustomSource(a.source);
    if (!src) throw new Error('Paste a Hugging Face model name (owner/model or owner/model:Q5_K_M) or an https link to a .gguf, .safetensors or .onnx file.');
    if (src.type === 'hf-gguf' && a.kind !== 'chat') throw new Error('A model name without a file is read as a chat model (GGUF). For image or voice files, paste the link to the file itself.');
    const label = a.title || (src.type === 'hf-gguf' ? `${src.repo} (${src.quant})` : src.fileName);
    const id = `custom-${slug(src.type === 'hf-gguf' ? `${src.repo}-${src.quant}` : src.fileName)}`;
    return this.startJob('model', `model:${id}`, label, async (job, signal) => {
      if (src.type === 'hf-gguf') {
        const r = await this.fetchGguf(job, signal, src.repo, src.quant, 'F16', slug(`${src.repo.split('/').pop()}-${src.quant}`));
        this.record({ id, kind: 'chat', title: label, files: r.files, gguf: r.gguf, mmproj: r.mmproj, custom: true, source: src.repo, bytes: r.files.reduce((s, f) => s + statSync(join(this.modelsDir, f)).size, 0), at: now() });
        return;
      }
      let rel: string;
      if (a.kind === 'image') rel = `image/${a.folder ?? 'checkpoints'}/${src.fileName}`;
      else if (a.kind === 'chat') {
        if (!/\.gguf$/i.test(src.fileName)) throw new Error('Built-in chat runs GGUF files. Pick the .gguf link (or use Ollama for other formats).');
        rel = `chat/${slug(src.fileName.replace(/\.gguf$/i, ''))}/${src.fileName}`;
      } else rel = `voice/${slug(src.fileName)}/${src.fileName}`;
      job.step = `Downloading ${src.fileName}`; this.emit();
      await download(src.url, join(this.modelsDir, rel), { fetch: this.d.fetch, signal, onProgress: this.progress(job) });
      // Image files are listed straight from their folders (setups pick them); only chat and voice need a record.
      if (a.kind !== 'image') this.record({ id, kind: a.kind, title: label, files: [rel], gguf: a.kind === 'chat' ? rel : undefined, dir: a.kind === 'chat' ? undefined : dirname(rel), custom: true, source: src.url, bytes: statSync(join(this.modelsDir, rel)).size, at: now() });
    });
  }

  removeModel(id: string) {
    const all = this.manifest();
    const m = all[id];
    if (!m) return false;
    const share = this.shareSettings();
    if (share && this.shareModel(share) === id) throw new Error(`${m.title} is shared with your network. Turn sharing off in Settings → Models first, or share another model.`);
    if (this.chat.model === id) this.stopChat();
    if (this.side?.model === id) this.stopSide();
    // Shared image files (one text encoder for two models) stay while another installed model uses them.
    const others = new Set(Object.values(all).filter((x) => x.id !== id).flatMap((x) => x.files));
    for (const f of m.files) if (!others.has(f)) removeTree(join(this.modelsDir, f));
    if (m.gguf) { try { const d = dirname(join(this.modelsDir, m.gguf)); if (!readdirSync(d).length) rmSync(d, { recursive: true }); } catch { /* keep */ } }
    delete all[id];
    this.saveManifest(all);
    this.emit();
    return true;
  }

  removeImageFile(folder: ImageFolder, file: string) {
    if (!IMAGE_FOLDERS.includes(folder) || file.includes('..')) return false;
    const p = join(this.modelsDir, 'image', folder, file);
    if (!existsSync(p)) return false;
    rmSync(p, { force: true });
    return true;
  }

  // ── Chat (llama-server) ──────────────────────────────────────────────
  chatStatus() { return this.chat; }

  /**
   * Starts llama-server with this model (or reuses the running one) and returns its address.
   * `auto`: size the context to the memory free for it (Settings → Auto). `grow`: a conversation
   * needs this much context; keep it even if it is more than fits.
   */
  ensureChat(modelId: string, o: { ctx?: number; auto?: boolean; grow?: boolean } = {}): Promise<string> {
    // 0.42: while chat is shared with the network, the shared server is the only one: every request
    // (Chat, Work, Tasks, background jobs) uses its model, and asking for more context gets what it has.
    // While images are being made it waits for the shared server to come back.
    if (this.shareSettings()) return this.shareRun.paused ? this.shareRun.resumed.then(() => this.ensureShared()) : this.ensureShared();
    const running = this.chat.state === 'ready' && this.chat.model === modelId && this.chatProc && this.chatProc.exitCode === null && this.chat.url ? this.chat.url : null;
    if (this.chatStarting && this.chat.model === modelId) return this.chatStarting;
    if (o.auto) {
      // While Compare runs two models, the main one is left as it is; afterwards Auto sizes it again.
      if (running && (this.side || ((this.chat.auto || this.chat.grown) && !this.pairSized))) return Promise.resolve(running);
      if (running && this.pairSized) return this.launchChat(modelId, o);
      return (async () => {
        // A server started by hand with a context too big for the GPU is restarted at the size that fits.
        if (running) { try { if ((this.chat.ctx ?? 0) <= (await this.chatFit(modelId)).ctx) return running; } catch { return running; } }
        return this.launchChat(modelId, o);
      })();
    }
    // Reuse the running server unless it was started with a smaller context than this asks for.
    const want = Math.min(MAX_CHAT_CTX, Math.max(MIN_CHAT_CTX, o.ctx ?? 0));
    if (running && (this.chat.ctx ?? 0) >= want) return Promise.resolve(running);
    return this.launchChat(modelId, o);
  }

  private launchChat(modelId: string, o: { ctx?: number; auto?: boolean; grow?: boolean }): Promise<string> {
    if (this.chatStarting && this.chat.model === modelId) return this.chatStarting;
    this.chatStarting = this.startChat(modelId, o).finally(() => { this.chatStarting = null; });
    return this.chatStarting;
  }

  /** Video memory kept for other apps (Settings → Auto-scale), in MB. */
  private reserveMb(): number {
    try { const v = Number(JSON.parse(this.d.kvGet('lotus.settings.v1') || '{}').vramReserveMb); if (Number.isFinite(v) && v >= 0) return Math.min(v, 16384); } catch { /* default */ }
    return 1024;
  }

  /** Memory the chat model may use right now, in MB; null when it can't be told (no GPU reading, no GPU). */
  private async chatBudgetMb(): Promise<number | null> {
    const reserve = this.reserveMb();
    // What our own running server holds is free for the model that replaces it.
    const own = this.chatProc && this.chatProc.exitCode === null ? this.chat.memMb ?? 0 : 0;
    const gpu = await (this.d.gpuMemory ?? gpuMemory)().catch(() => null);
    if (gpu) return gpu.totalMb - gpu.usedMb + own - reserve;
    const mc = await this.machine();
    // Apple silicon: Metal lets one app use about 70 % of the shared memory.
    if (mc.unified) return mc.ramGb * 1024 * 0.7 - reserve;
    // A GPU with no live reading (Intel, AMD on Windows): its size minus what the desktop usually takes.
    if (mc.vramGb > 0) return mc.vramGb * 1024 - 512 - reserve;
    return null;
  }

  private modelFiles(modelId: string) {
    const m = this.manifest()[modelId];
    if (!m?.gguf) throw new Error(`${modelId} isn't downloaded for the built-in engine. Get it in Settings → Models.`);
    const size = (rel?: string) => { try { return rel ? statSync(join(this.modelsDir, rel)).size / MB : 0; } catch { return 0; } };
    return { m, gguf: m.gguf, info: readGgufInfo(join(this.modelsDir, m.gguf)), weightsMb: size(m.gguf) + size(m.mmproj), hasVision: !!m.mmproj };
  }

  /** The context the built-in chat engine can give this model on this computer right now. */
  async chatFit(modelId: string): Promise<ChatFit> {
    const f = this.modelFiles(modelId);
    const input = { info: f.info, weightsMb: f.weightsMb, hasVision: f.hasVision, budgetMb: await this.chatBudgetMb(), min: MIN_CHAT_CTX, max: MAX_CHAT_CTX };
    const fit = fitChatCtx(input);
    // 0.21.0: a mixture-of-experts model too big for the card keeps its experts in system memory.
    const moe = planMoe(input);
    return moe ? { ...fit, ctx: moe.ctx, fits: moe.fits, moe } : fit;
  }

  private async startChat(modelId: string, o: { ctx?: number; auto?: boolean; grow?: boolean; share?: SharedCfg }): Promise<string> {
    const prev = this.chatProc;
    this.stopChat(false);
    this.pairSized = false;
    const { m, gguf, info, weightsMb, hasVision } = this.modelFiles(modelId);
    // Measure free memory only once the old server has let go of its share (and, when sharing, of its port).
    if (prev && (o.auto || o.share)) { await Promise.race([prev.exited, Bun.sleep(5000)]); await Bun.sleep(500); }
    let fit: ChatFit | undefined;
    try { fit = await this.chatFit(modelId); } catch { fit = undefined; }
    const ctx = o.share ? o.share.ctx : o.auto && fit ? fit.ctx : Math.min(MAX_CHAT_CTX, Math.max(MIN_CHAT_CTX, o.ctx ?? 0));
    const exe = this.exe('llama', 'llama-server');
    const help = await this.sdcppHelp(exe);
    // Experts in system memory only when the context is the one the split was planned for.
    const moe = fit?.moe && fit.moe.cpuLayers > 0 && ctx <= fit.moe.ctx && help.includes('--n-cpu-moe') ? fit.moe : undefined;
    // Video memory this server holds (what the next model may take over when this one stops).
    const memMb = moe ? moe.gpuMb : memoryMb(info, weightsMb, hasVision, ctx);
    const port = o.share ? o.share.port : await freePort();
    const args = ['-m', join(this.modelsDir, gguf), '--host', '127.0.0.1', '--port', String(port), '-c', String(ctx), '-np', '1', '--alias', modelId, '--no-webui', '--jinja', '--api-key', ENGINE_KEY];
    // 0.42: shared with the network: every address, and the network's key next to Lotus's own (llama-server
    // takes several keys separated by commas), so the other computer and Lotus itself both get in.
    if (o.share) { args[args.indexOf('--host') + 1] = '0.0.0.0'; args[args.indexOf('--api-key') + 1] = `${o.share.key},${ENGINE_KEY}`; }
    if (m.mmproj) args.push('--mmproj', join(this.modelsDir, m.mmproj));
    // 0.14.2: llama-server separates thinking from the answer (<think>…</think> → reasoning_content) even
    // for templates it doesn't recognise; before, a model's thinking streamed into Chat's answer.
    if (help.includes('--reasoning-format')) args.push('--reasoning-format', 'deepseek');
    if (moe) args.push('--n-cpu-moe', String(moe.cpuLayers));
    const logPath = join(this.enginesDir, ENGINE_DIR.llama, 'server.log');
    mkdirSync(dirname(logPath), { recursive: true });
    const how = { auto: !!o.auto, grown: !!o.grow, fit, memMb, ...(o.share ? { shared: true } : {}) };
    this.chat = { state: 'starting', model: modelId, port, ctx, ...how };
    this.sharedCfg = null;
    this.emit();
    this.d.log?.(`llama-server${o.share ? ' (shared with the network)' : ''}: ${gguf} on ${port}, context ${ctx}${fit?.budgetMb != null ? ` (about ${memMb} MB of ${fit.budgetMb} MB free${moe ? `; experts of the first ${moe.cpuLayers} layers (${moe.cpuMb} MB) in system memory` : fit.fits ? '' : '; the model is bigger than that, so part of it runs on the CPU'})` : ''}`);
    const proc = Bun.spawn([exe, ...args], { cwd: dirname(exe), stdout: Bun.file(logPath), stderr: Bun.file(logPath), stdin: 'ignore', windowsHide: true });
    this.chatProc = proc;
    const url = `http://127.0.0.1:${port}`;
    guardEngine(url);
    const f = this.d.fetch ?? fetch;
    const t0 = now();
    while (now() - t0 < 300_000) {
      if (proc.exitCode !== null || this.chatProc !== proc) {
        const log = (() => { try { return readFileSync(logPath, 'utf8'); } catch { return ''; } })();
        const tail = log.split('\n').filter((l) => /error|failed|unable|out of memory/i.test(l)).slice(-3).join(' ');
        const msg = (o.share && portTaken(log) ? `Port ${port} is already used by another program, so Lotus can't share chat on it. Pick another port in Settings → Models → Share chat with my network.` : null)
          ?? engineTooOld(log, m.title, this.engines().llama?.tag)
          ?? `The built-in chat engine stopped while loading ${m.title}${tail ? `: ${tail.slice(0, 300)}` : ''}. The model may be too big for this computer; try a smaller one.`;
        if (this.chatProc === proc) { this.chat = { state: 'error', model: modelId, error: msg, ...(o.share ? { shared: true } : {}) }; this.chatProc = null; this.emit(); }
        throw new Error(msg);
      }
      try {
        const r = await f(`${url}/health`, { signal: AbortSignal.timeout(2000) });
        if (r.ok) {
          this.chat = { state: 'ready', model: modelId, url, port, ctx, ...how };
          if (o.share) { this.sharedCfg = { ...o.share }; this.watchShared(proc, modelId, url); }
          this.emit();
          return url;
        }
      } catch { /* loading */ }
      await Bun.sleep(400);
    }
    this.stopChat();
    throw new Error(`${m.title} took more than five minutes to load, so Lotus stopped waiting.`);
  }

  stopChat(emit = true) {
    this.stopSide();
    const p = this.chatProc;
    this.chatProc = null;
    this.sharedCfg = null;
    if (p && p.exitCode === null) { try { p.kill(); } catch { /* gone */ } }
    if (this.chat.url) releaseEngine(this.chat.url);
    this.chat = { state: 'stopped' };
    if (emit) this.emit();
    return true;
  }

  // ── 0.29 Compare: two built-in models at once ─────────────────────────
  /**
   * Can models `a` and `b` answer at the same time, each with `ctx` tokens of context? Only when the
   * graphics card (or a Mac's shared memory) has room for both. Without a graphics card, or when they
   * don't fit, the answer is no and Compare runs them one after another (on a processor two models at
   * once are not faster, they just share it).
   */
  async pairFit(a: string, b: string, ctx: number): Promise<{ fits: boolean; needMb: number; budgetMb: number | null; reason?: 'no-gpu' | 'too-big' | 'same' | 'shared' }> {
    if (a === b) return { fits: false, needMb: 0, budgetMb: null, reason: 'same' };
    // 0.42: while chat is shared with the network, only the shared model runs.
    if (this.shareSettings()) return { fits: false, needMb: 0, budgetMb: null, reason: 'shared' };
    const fa = this.modelFiles(a), fb = this.modelFiles(b);
    const c = Math.min(MAX_CHAT_CTX, Math.max(MIN_CHAT_CTX, ctx));
    const needMb = memoryMb(fa.info, fa.weightsMb, fa.hasVision, c) + memoryMb(fb.info, fb.weightsMb, fb.hasVision, c);
    const base = await this.chatBudgetMb();
    if (base === null) return { fits: false, needMb, budgetMb: null, reason: 'no-gpu' };
    // What our own second server holds is free for this pair too.
    const budgetMb = Math.round(base + (this.side && this.side.proc.exitCode === null ? this.side.memMb : 0));
    return needMb <= budgetMb ? { fits: true, needMb, budgetMb } : { fits: false, needMb, budgetMb, reason: 'too-big' };
  }

  /**
   * Starts `a` on the main server and `b` on a second one, both with at least `ctx` tokens, and returns
   * both addresses; or null (with the reason) when they don't fit together.
   */
  async ensurePair(a: string, b: string, ctx: number): Promise<{ urls: [string, string] | null; reason?: string }> {
    const fit = await this.pairFit(a, b, ctx);
    if (!fit.fits) return { urls: null, reason: fit.reason };
    const c = Math.min(MAX_CHAT_CTX, Math.max(MIN_CHAT_CTX, ctx));
    const fb = this.modelFiles(b);
    const needB = memoryMb(fb.info, fb.weightsMb, fb.hasVision, c);
    // Keep the main server if it already runs `a` with enough context and still leaves room for `b`;
    // otherwise start it again at the smaller size (an Auto server usually takes all the free memory).
    const running = this.chat.state === 'ready' && this.chat.model === a && this.chatProc?.exitCode === null && (this.chat.ctx ?? 0) >= c;
    const fa = this.modelFiles(a);
    const mainMb = running ? this.chat.memMb ?? memoryMb(fa.info, fa.weightsMb, fa.hasVision, this.chat.ctx ?? c) : memoryMb(fa.info, fa.weightsMb, fa.hasVision, c);
    let urlA: string;
    if (running && fit.budgetMb !== null && fit.budgetMb - mainMb >= needB) urlA = this.chat.url!;
    else {
      const keepSide = this.side;
      this.side = null; // startChat stops the side server; keep it if it already runs `b`
      try { urlA = await this.launchChat(a, { ctx: c }); } finally { if (keepSide && keepSide.proc.exitCode === null) { if (keepSide.model === b && keepSide.ctx >= c) this.side = keepSide; else { try { keepSide.proc.kill(); } catch { /* gone */ } } } }
      this.pairSized = true;
    }
    const urlB = await this.ensureSide(b, c, needB);
    return { urls: [urlA, urlB] };
  }

  private async ensureSide(modelId: string, ctx: number, memMb: number): Promise<string> {
    if (this.side && this.side.model === modelId && this.side.ctx >= ctx && this.side.proc.exitCode === null) return this.side.url;
    this.stopSide();
    const { m, gguf } = this.modelFiles(modelId);
    const exe = this.exe('llama', 'llama-server');
    const help = await this.sdcppHelp(exe);
    const port = await freePort();
    const args = ['-m', join(this.modelsDir, gguf), '--host', '127.0.0.1', '--port', String(port), '-c', String(ctx), '-np', '1', '--alias', modelId, '--no-webui', '--jinja', '--api-key', ENGINE_KEY];
    if (m.mmproj) args.push('--mmproj', join(this.modelsDir, m.mmproj));
    if (help.includes('--reasoning-format')) args.push('--reasoning-format', 'deepseek');
    const logPath = join(this.enginesDir, ENGINE_DIR.llama, 'server-2.log');
    mkdirSync(dirname(logPath), { recursive: true });
    this.d.log?.(`llama-server (second, for Compare): ${gguf} on ${port}, context ${ctx} (about ${memMb} MB)`);
    const proc = Bun.spawn([exe, ...args], { cwd: dirname(exe), stdout: Bun.file(logPath), stderr: Bun.file(logPath), stdin: 'ignore', windowsHide: true });
    const url = `http://127.0.0.1:${port}`;
    guardEngine(url);
    this.side = { model: modelId, url, ctx, memMb, proc };
    const f = this.d.fetch ?? fetch;
    const t0 = now();
    while (now() - t0 < 300_000) {
      if (proc.exitCode !== null || this.side?.proc !== proc) {
        if (this.side?.proc === proc) this.side = null;
        throw new Error(`The second chat engine stopped while loading ${m.title}. There may not be room for two models; Compare will run them one after another.`);
      }
      try { const r = await f(`${url}/health`, { signal: AbortSignal.timeout(2000) }); if (r.ok) return url; } catch { /* loading */ }
      await Bun.sleep(400);
    }
    this.stopSide();
    throw new Error(`${m.title} took more than five minutes to load as the second model.`);
  }

  /** Stops the second server (Compare finished); its memory is free again. */
  stopSide() {
    const s = this.side;
    this.side = null;
    if (s && s.proc.exitCode === null) { try { s.proc.kill(); } catch { /* gone */ } }
    if (s) releaseEngine(s.url);
    return true;
  }
  sideStatus() { return this.side ? { model: this.side.model, url: this.side.url, ctx: this.side.ctx, memMb: this.side.memMb } : null; }

  /** Stops llama-server and waits until it has really exited and the GPU driver has freed its memory. */
  async stopChatAndWait(): Promise<void> {
    const p = this.chatProc;
    this.stopChat();
    if (!p) return;
    await Promise.race([p.exited, Bun.sleep(10_000)]);
    await Bun.sleep(1500);
  }

  // ── Images (sd-cli) ──────────────────────────────────────────────────
  profiles(): ImageProfile[] {
    try { const l = JSON.parse(this.d.kvGet(PROFILES_KEY) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; }
  }

  /** Missing files for a profile, as "VAE (ae.safetensors)" phrases. */
  missingFiles(p: ImageProfile): string[] {
    const label: Record<Slot, string> = { model: 'the model file', vae: 'VAE', clip_l: 'CLIP-L', clip_g: 'CLIP-G', t5xxl: 'T5-XXL', llm: 'text encoder' };
    return missingFor(p, (folder, file) => existsSync(this.imagePath(folder, file))).map((s) => (p.files[s] ? `${label[s]} (${p.files[s]})` : label[s]));
  }

  private sdHelp = new Map<string, Promise<string>>();
  /** A program's --help text (cached per program: sd-cli, llama-server), to use only the switches the installed build knows. */
  private sdcppHelp(exe: string): Promise<string> {
    let hit = this.sdHelp.get(exe);
    if (!hit) {
      hit = (async () => {
        try {
          const proc = Bun.spawn([exe, '--help'], { cwd: dirname(exe), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', windowsHide: true });
          // A program that doesn't stop after --help mustn't hold up a chat or an image.
          const kill = setTimeout(() => { try { proc.kill(); } catch { /* gone */ } }, 8000);
          const [out, err] = await Promise.all([new Response(proc.stdout as ReadableStream).text(), new Response(proc.stderr as ReadableStream).text()]);
          await proc.exited;
          clearTimeout(kill);
          return `${out}\n${err}`;
        } catch { return ''; }
      })();
      this.sdHelp.set(exe, hit);
    }
    return hit;
  }

  async generateImage(p: ImageProfile, run: Omit<SdRun, 'output' | 'lowVram' | 'autoFit' | 'seamless' | 'controlCpu'>, o: { signal?: AbortSignal; onProgress?: (step: number, total: number, preview?: string) => void; loras?: LoraUse[]; seamless?: boolean; /** 0.42: the person agreed to pause the chat shared with the network. */ pauseShare?: boolean } = {}): Promise<string[]> {
    const exe = this.exe('sd', 'sd-cli');
    const missing = this.missingFiles(p);
    if (missing.length) throw new Error(`${p.name} is missing ${missing.join(', ')}. Open Settings → Models → Image Setups to fix it.`);
    if (this.imageBusy) throw new Error('The built-in image engine is already making an image. Wait for it to finish.');
    this.imageBusy = true;
    const m = await this.machine();
    // A chat model holding the GPU's memory makes big image models fail or crawl: unload it first on
    // GPUs under 16 GB, and on Macs up to 32 GB, where chat and images share the same memory (Metal
    // ran out with both loaded, 0.10.5). It loads again on the next message.
    const small = m.vramGb > 0 && (m.unified ? m.vramGb <= 32 : m.vramGb < 16);
    // 0.42: the server shared with the network is only stopped when the person agreed (pauseShare), below.
    const sharing = small && !!this.shareSettings();
    if (this.chat.state !== 'stopped' && small && !sharing) await this.stopChatAndWait();
    const outDir = join(this.enginesDir, ENGINE_DIR.sd, 'out', `${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    mkdirSync(outDir, { recursive: true });
    let lowVram = m.gpu === 'none' || (!m.unified && m.vramGb > 0 && m.vramGb < 12);
    const vaeTiling = m.unified && m.vramGb <= 32;
    const help = await this.sdcppHelp(exe);
    const autoFit = help.includes('--auto-fit');
    // 0.30: painting over part of a picture and seamless patterns need switches newer builds have.
    const seamless = o.seamless ? sdcppSeamless(help) : [];
    if (o.seamless && !seamless.length) { this.imageBusy = false; throw new Error('This version of the image engine can\'t make seamless patterns. Update stable-diffusion.cpp in Settings → Engines.'); }
    if (run.mask && help && !sdcppHasMask(help)) { this.imageBusy = false; throw new Error('This version of the image engine can\'t paint over part of a picture. Update stable-diffusion.cpp in Settings → Engines.'); }
    // 0.31: guides (ControlNet). On smaller cards without auto-fit the guide model waits in normal memory.
    if (run.control && help && !sdcppHasGuides(help)) { this.imageBusy = false; throw new Error('This version of the image engine can\'t use guides. Update stable-diffusion.cpp in Settings → Engines.'); }
    const guideCpu = run.control ? sdcppGuideCpu(help) : [];
    // Out of memory with the low-memory switches too (0.14.2): once more with 3 GiB spare and the CFG
    // branches run one after the other (when this sd-cli has the switch).
    let tight = false;
    // 0.38 (critique #8): a rough preview of the picture as it forms, every few steps (sd-cli's latent
    // projection: no extra model, almost free). Builds without the switch, or a run it trips up, go without.
    let preview = sdcppPreview(help);
    const previewPath = join(outDir, 'preview.png');
    const logPath = join(this.enginesDir, ENGINE_DIR.sd, 'last-run.log');
    let log = '';
    let paused = false;
    if (sharing) { try { paused = await this.pauseShare(o.pauseShare === true, 'images'); } catch (e) { this.imageBusy = false; throw e; } }
    try {
     // Ran out of memory with the normal switches: try once more with the low-memory ones.
     for (let attempt = 0; ; attempt++) {
      const controlCpu = run.control && (guideOnCpu(m, autoFit) || (attempt > 0 && !autoFit && m.gpu !== 'none')) ? guideCpu : undefined;
      const args = [...sdcppArgs(p, { ...run, seamless, controlCpu, output: join(outDir, 'lotus.png'), lowVram, autoFit, vaeTiling: vaeTiling || attempt > 0, ...(tight ? { reserveGb: 3, ...(help.includes('--batched-cfg') ? { batchedCfg: false } : {}) } : {}) }, this.imagePath, o.loras ?? []),
        ...(preview ? ['--preview', 'proj', '--preview-path', previewPath, '--preview-interval', String(Math.max(1, Math.round(run.steps / 8)))] : [])];
      const sendPreview = previewSender(previewPath);
      log = '';
      const proc = Bun.spawn([exe, ...args], { cwd: dirname(exe), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', windowsHide: true });
      const onAbort = () => { try { proc.kill(); } catch { /* gone */ } };
      o.signal?.addEventListener('abort', onAbort, { once: true });
      const read = async (s: ReadableStream<Uint8Array>) => {
        const dec = new TextDecoder();
        // Sampling steps only: sd-cli also draws bars while it loads weights and decodes tiles.
        const onStep = sdcppStepReader(run.steps, run.init ? run.strength ?? 0.65 : undefined, (step, total) => o.onProgress?.(step, total, preview ? sendPreview() : undefined));
        for await (const chunk of s) {
          const text = dec.decode(chunk, { stream: true });
          log += text;
          if (log.length > 200_000) log = log.slice(-100_000);
          onStep(text);
        }
      };
      await Promise.all([read(proc.stdout as ReadableStream<Uint8Array>), read(proc.stderr as ReadableStream<Uint8Array>)]);
      const code = await proc.exited;
      o.signal?.removeEventListener('abort', onAbort);
      try { writeFileSync(logPath, log); } catch { /* best effort */ }
      if (o.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      try { rmSync(previewPath, { force: true }); } catch { /* not made */ }
      const made = readdirSync(outDir).filter((f) => /\.png$/i.test(f)).sort().map((f) => join(outDir, f));
      if (code !== 0 || !made.length) {
        const oom = sdcppMemoryError(log, m.vramGb);
        if (preview && !oom && /preview/i.test(log)) { preview = false; this.d.log?.('sd-cli failed with the preview on; trying again without it'); continue; }
        if (oom && attempt === 0 && !lowVram) { lowVram = true; this.d.log?.('sd-cli ran out of memory; retrying with low-memory switches'); continue; }
        if (oom && lowVram && autoFit && !tight && attempt < 2) { tight = true; this.d.log?.('sd-cli ran out of memory; retrying with more video memory spare'); continue; }
        if (oom) throw new Error(`${oom} The full log is in ${logPath}.`);
        const why = log.split(/[\r\n]+/).filter((l) => /error|fail|not found|unknown/i.test(l)).slice(-3).join(' ').slice(0, 400);
        throw new Error(`The built-in image engine didn't make an image${why ? `: ${why}` : ''}. The full log is in ${logPath}.`);
      }
      return made;
     }
    } finally { this.imageBusy = false; if (paused) this.resumeShare(); }
  }

  // ── Image helpers: AI upscaler and background remover (0.30) ──────────

  /** Which helper models are downloaded (src/images/tools.ts). */
  imageTools(): Record<ImageToolId, { have: boolean; bytes: number; path: string }> {
    const out = {} as Record<ImageToolId, { have: boolean; bytes: number; path: string }>;
    for (const id of IMAGE_TOOL_IDS) {
      const full = join(this.modelsDir, imageToolPath(IMAGE_TOOLS[id]));
      let bytes = 0;
      try { bytes = statSync(full).size; } catch { /* not there */ }
      out[id] = { have: bytes > 0, bytes, path: full };
    }
    return out;
  }

  private toolDownloads = new Map<ImageToolId, Promise<string>>();
  /**
   * Downloads a helper model once (the first time a tool needs it) and gives its full path. A copy
   * that fails is retried from the next link; a half-finished download from a link that failed is
   * thrown away, so two sources never get mixed in one file.
   */
  ensureImageTool(id: ImageToolId, o: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<string> {
    const t = IMAGE_TOOLS[id];
    const full = join(this.modelsDir, imageToolPath(t));
    if (existsSync(full) && statSync(full).size > 0) return Promise.resolve(full);
    let hit = this.toolDownloads.get(id);
    if (!hit) {
      hit = (async () => {
        let last: unknown;
        for (const url of t.urls) {
          try {
            return await download(url, full, { fetch: this.d.fetch, signal: o.signal, onProgress: (x) => o.onProgress?.(x.done, x.total) });
          } catch (e) {
            last = e;
            if (o.signal?.aborted) throw e;
            try { rmSync(`${full}.part`, { force: true }); } catch { /* keep */ }
          }
        }
        throw new Error(`Lotus couldn't download ${t.purpose} (${t.title}). Check the internet connection and try again. ${(last as Error)?.message ?? ''}`.trim());
      })();
      this.toolDownloads.set(id, hit);
      hit.finally(() => this.toolDownloads.delete(id)).catch(() => undefined);
    }
    return hit;
  }

  /**
   * Makes a picture 4× bigger with a Real-ESRGAN model (sd-cli -M upscale). It works on the processor
   * too, only slower; the model is small, so a chat model doesn't need to be unloaded first.
   */
  async upscaleImage(input: string, model: string, o: { signal?: AbortSignal; onProgress?: (step: number, total: number) => void } = {}): Promise<string> {
    const exe = this.exe('sd', 'sd-cli');
    const help = await this.sdcppHelp(exe);
    if (help && !sdcppHasUpscale(help)) throw new Error('This version of the image engine can\'t upscale with AI. Update stable-diffusion.cpp in Settings → Engines, or use a plain resize.');
    if (this.imageBusy) throw new Error('The built-in image engine is busy making a picture. Wait for it to finish.');
    this.imageBusy = true;
    const outDir = join(this.enginesDir, ENGINE_DIR.sd, 'out', `up${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    mkdirSync(outDir, { recursive: true });
    const out = join(outDir, 'upscaled.png');
    const logPath = join(this.enginesDir, ENGINE_DIR.sd, 'last-run.log');
    let log = '';
    try {
      const args = ['-M', 'upscale', '--upscale-model', model, '-i', input, '-o', out];
      const proc = Bun.spawn([exe, ...args], { cwd: dirname(exe), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', windowsHide: true });
      const onAbort = () => { try { proc.kill(); } catch { /* gone */ } };
      o.signal?.addEventListener('abort', onAbort, { once: true });
      const read = async (st: ReadableStream<Uint8Array>) => {
        const dec = new TextDecoder();
        for await (const chunk of st) {
          const text = dec.decode(chunk, { stream: true });
          log += text;
          if (log.length > 200_000) log = log.slice(-100_000);
          const pr = sdcppProgress(text);
          if (pr) o.onProgress?.(pr.step, pr.total);
        }
      };
      await Promise.all([read(proc.stdout as ReadableStream<Uint8Array>), read(proc.stderr as ReadableStream<Uint8Array>)]);
      const code = await proc.exited;
      o.signal?.removeEventListener('abort', onAbort);
      try { writeFileSync(logPath, log); } catch { /* best effort */ }
      if (o.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      const made = existsSync(out) ? out : readdirSync(outDir).filter((f) => /\.png$/i.test(f)).map((f) => join(outDir, f))[0];
      if (code !== 0 || !made) {
        const why = log.split(/[\r\n]+/).filter((l) => /error|fail|not found|unknown|memory/i.test(l)).slice(-3).join(' ').slice(0, 400);
        throw new Error(`The AI upscaler didn't finish${why ? `: ${why}` : ''}. The full log is in ${logPath}.`);
      }
      return made;
    } finally { this.imageBusy = false; }
  }

  // ── AI video (sd-cli -M vid_gen, 0.21) ───────────────────────────────
  /** Installed AI video models with their size and files. */
  /** (0.35) Can the installed image engine keep a character from reference pictures in a clip? */
  async videoTakesRefs(): Promise<boolean> {
    try { return sdcppHasRefs(await this.sdcppHelp(this.exe('sd', 'sd-cli'))); } catch { return false; }
  }

  videoModels(): { id: string; title: string; family: VideoFamily; files: VideoFiles }[] {
    const out: { id: string; title: string; family: VideoFamily; files: VideoFiles }[] = [];
    for (const m of this.installed()) {
      if (m.kind !== 'video') continue;
      const v = m.entryId ? entryById(m.entryId)?.video : undefined;
      if (v) out.push({ id: m.id, title: m.title, family: v.family, files: v.files });
    }
    return out;
  }

  /** Is the image engine free (no picture or video being made)? */
  imageEngineBusy() { return this.imageBusy; }

  /**
   * Makes one AI video clip. Never takes Lotus down with it: sd-cli is its own program, a run that
   * runs out of memory steps down `attempts` (more memory spare, fewer frames, smaller picture), a run
   * that prints nothing for 30 minutes is stopped, and every failure ends in a plain sentence.
   * Returns the clip sd-cli wrote (an .avi, or numbered PNG frames from older builds) and the attempt that worked.
   */
  async generateVideoClip(model: { title: string; family: VideoFamily; files: VideoFiles }, attempts: VideoAttempt[], run: Omit<VideoRun, 'output' | 'help'>,
    o: { signal?: AbortSignal; onProgress?: (step: number, total: number) => void; onRetry?: (why: string, next: VideoAttempt) => void; watchdogMs?: number } = {}): Promise<{ files: string[]; attempt: VideoAttempt; dir: string }> {
    const exe = this.exe('sd', 'sd-cli');
    const f = model.files;
    const need: [('diffusion_models' | 'vae' | 'text_encoders'), string][] = [['diffusion_models', f.model], ...(f.high ? [['diffusion_models', f.high] as ['diffusion_models', string]] : []), ['vae', f.vae], ['text_encoders', f.t5xxl]];
    const missing = need.filter(([folder, file]) => !existsSync(this.imagePath(folder, file))).map(([, file]) => file);
    if (missing.length) throw new Error(`${model.title} is missing ${missing.join(', ')}. Remove it in Settings → Models and download it again.`);
    const help = await this.sdcppHelp(exe);
    if (!sdcppHasVideo(help)) throw new Error('The installed image engine is too old to make video. Update it in Settings → Engines (stable-diffusion.cpp) and try again.');
    // The weights wait in RAM while the card works: with too little free, Windows would swap for hours.
    if (run.lowVram) {
      const gb = need.filter(([folder]) => folder !== 'vae').reduce((s, [folder, file]) => { try { return s + statSync(this.imagePath(folder, file)).size / 1e9; } catch { return s; } }, 0);
      const free = (this.d.freeRamGb ?? (() => freemem() / 1e9))();
      if (free > 0 && free < gb * 0.8) throw new Error(`Making this video needs about ${Math.ceil(gb * 0.8)} GB of free computer memory (RAM) and only ${free.toFixed(1)} GB is free. Close big programs (browsers with many tabs, games) and try again.`);
    }
    if (this.imageBusy) throw new Error('The built-in image engine is busy making a picture or another clip. Wait for it to finish.');
    this.imageBusy = true;
    const m = await this.machine();
    const small = m.vramGb > 0 && (m.unified ? m.vramGb <= 48 : m.vramGb < 24);
    // 0.42: video never stops the chat shared with the network; it asks for sharing to be turned off.
    if (small && this.shareSettings()) { this.imageBusy = false; throw new Error('Lotus is sharing chat with your network, and making video on this graphics card would stop the shared AI for a long time. Turn sharing off in Settings → Models to make video.'); }
    if (this.chat.state !== 'stopped' && small) await this.stopChatAndWait();
    const logPath = join(this.enginesDir, ENGINE_DIR.sd, 'last-video.log');
    const totals = new Set(videoStepTotals(model.family, run.quality));
    let log = '';
    try {
      for (let i = 0; i < attempts.length; i++) {
        const at = attempts[i];
        const outDir = join(this.enginesDir, ENGINE_DIR.sd, 'out', `v${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
        mkdirSync(outDir, { recursive: true });
        const args = sdcppVideoArgs(model.family, f, at, { ...run, help, output: join(outDir, 'clip.avi') }, (folder, file) => this.imagePath(folder, file));
        log = '';
        const proc = Bun.spawn([exe, ...args], { cwd: dirname(exe), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', windowsHide: true });
        let stalled = false;
        const kill = () => { try { proc.kill(); } catch { /* gone */ } };
        o.signal?.addEventListener('abort', kill, { once: true });
        const quiet = o.watchdogMs ?? 30 * 60_000;
        let dog = setTimeout(() => { stalled = true; kill(); }, quiet);
        const read = async (s: ReadableStream<Uint8Array>) => {
          const dec = new TextDecoder();
          const readers = [...totals].map((t) => sdcppStepReader(t, undefined, (step, total) => o.onProgress?.(step, total)));
          for await (const chunk of s) {
            clearTimeout(dog); dog = setTimeout(() => { stalled = true; kill(); }, quiet);
            const text = dec.decode(chunk, { stream: true });
            log += text;
            if (log.length > 200_000) log = log.slice(-100_000);
            for (const r of readers) r(text);
          }
        };
        await Promise.all([read(proc.stdout as ReadableStream<Uint8Array>), read(proc.stderr as ReadableStream<Uint8Array>)]);
        const code = await proc.exited;
        clearTimeout(dog);
        o.signal?.removeEventListener('abort', kill);
        try { writeFileSync(logPath, log); } catch { /* best effort */ }
        if (o.signal?.aborted) { removeTree(outDir); throw new DOMException('Stopped', 'AbortError'); }
        const made = readdirSync(outDir).filter((x) => /\.(avi|webm|mkv|mp4|png)$/i.test(x)).sort().map((x) => join(outDir, x));
        const videoFile = made.find((x) => !/\.png$/i.test(x));
        if (code === 0 && (videoFile || made.length > 1)) return { files: videoFile ? [videoFile] : made, attempt: at, dir: outDir };
        removeTree(outDir);
        if (stalled) throw new Error(`The image engine stopped answering for ${Math.round(quiet / 60_000)} minutes, so Lotus stopped it. The full log is in ${logPath}.`);
        const oom = sdcppMemoryError(log, m.vramGb);
        // A crash with no message (a driver reset, code 0xC0000005 and the like) gets the same smaller retry.
        const crashed = !oom && code !== 0 && !/unknown argument|invalid argument|not found|failed to load|cannot open/i.test(log);
        if ((oom || crashed) && i < attempts.length - 1) {
          const next = attempts[i + 1];
          const why = oom ? 'ran out of graphics memory' : 'stopped unexpectedly';
          this.d.log?.(`sd-cli video ${why}; retrying at ${next.width}×${next.height}, ${next.frames} frames`);
          o.onRetry?.(why, next);
          continue;
        }
        if (oom) throw new Error(`${oom.replace(/this image|no image was made/g, (x) => (x === 'this image' ? 'this clip' : 'no clip was made')).replace(/one image at a time/, 'a shorter clip')} Lotus already tried smaller settings. The full log is in ${logPath}.`);
        const why = log.split(/[\r\n]+/).filter((l) => /error|fail|not found|unknown/i.test(l)).slice(-3).join(' ').slice(0, 400);
        throw new Error(`The image engine didn't make the clip${why ? `: ${why}` : ''}. The full log is in ${logPath}.`);
      }
      throw new Error('The image engine didn\'t make the clip.');
    } finally { this.imageBusy = false; }
  }

  /** Removes a finished run's output folder once its images are saved to Lotus Studio/Images. */
  cleanOutputs(paths: string[]) { const dirs = new Set(paths.map((p) => dirname(p))); for (const d of dirs) removeTree(d); }

  // ── Voice (sherpa-onnx) ──────────────────────────────────────────────
  private voiceDir(id: string): string {
    const m = this.manifest()[id];
    const dir = m?.dir ? join(this.modelsDir, m.dir) : null;
    if (!dir || !existsSync(dir)) throw new Error(`The voice model ${id} isn't downloaded. Get it in Settings → Models.`);
    return dir;
  }

  /**
   * Arguments for sherpa-onnx-offline-tts for a downloaded voice model:
   *   Kokoro (voices.bin) and Piper (VITS) speak with their own speakers;
   *   PocketTTS (lm_main*.onnx) and ZipVoice (lexicon.txt + a Vocos vocoder) copy the voice in a
   *   reference recording (voice cloning; ZipVoice also needs what is said in it).
   */
  ttsArgs(dir: string, text: string, out: string, speaker = 0, speed = 1, ref?: { audio: string; text?: string; steps?: number }): string[] {
    const data = (() => { const f = findFile(dir, ['phontab'], 4); return f ? dirname(f) : ''; })();
    const tokens = findFile(dir, ['tokens.txt'], 3);
    const voices = findFile(dir, ['voices.bin'], 3);
    const scale = String(Math.round((1 / Math.max(0.5, Math.min(2, speed))) * 100) / 100);
    const onnx = (re: RegExp) => { const all = listFiles(dir, re, 3); return all.find((f) => /int8/i.test(f)) ?? all[0]; };
    const tail = ['--num-threads=4', `--output-filename=${out}`, text];
    const pocketMain = onnx(/lm_main.*\.onnx$/i);
    if (pocketMain) {
      if (!ref?.audio) throw new Error('PocketTTS copies a voice from a recording. Pick one of your voices, or make one in Voice → Voices.');
      const need = { flow: onnx(/lm_flow.*\.onnx$/i), enc: onnx(/(^|[\\/])encoder.*\.onnx$/i), dec: onnx(/(^|[\\/])decoder.*\.onnx$/i), cond: onnx(/text_conditioner.*\.onnx$/i), vocab: listFiles(dir, /vocab\.json$/i, 3)[0], scores: listFiles(dir, /token_scores\.json$/i, 3)[0] };
      if (Object.values(need).some((v) => !v)) throw new Error('That PocketTTS download is incomplete. Remove it in Settings → Models and download it again.');
      return [`--pocket-lm-flow=${need.flow}`, `--pocket-lm-main=${pocketMain}`, `--pocket-encoder=${need.enc}`, `--pocket-decoder=${need.dec}`, `--pocket-text-conditioner=${need.cond}`,
        `--pocket-vocab-json=${need.vocab}`, `--pocket-token-scores-json=${need.scores}`, `--reference-audio=${ref.audio}`, `--num-steps=${Math.max(1, Math.min(8, ref.steps ?? 2))}`, ...tail];
    }
    const lexicon = listFiles(dir, /lexicon\.txt$/i, 3)[0];
    const vocoder = listFiles(dir, /vocos.*\.onnx$/i, 3)[0];
    if (lexicon && vocoder) {
      if (!ref?.audio) throw new Error('ZipVoice copies a voice from a recording. Pick one of your voices, or make one in Voice → Voices.');
      if (!ref.text?.trim()) throw new Error('ZipVoice needs the words spoken in the voice\'s recording. Add them in Voice → Voices (Lotus can transcribe them with Whisper).');
      const enc = onnx(/encoder.*\.onnx$/i), dec = onnx(/decoder.*\.onnx$/i);
      if (!enc || !dec || !tokens) throw new Error('That ZipVoice download is incomplete. Remove it in Settings → Models and download it again.');
      return [`--zipvoice-encoder=${enc}`, `--zipvoice-decoder=${dec}`, ...(data ? [`--zipvoice-data-dir=${data}`] : []), `--zipvoice-lexicon=${lexicon}`, `--zipvoice-tokens=${tokens}`,
        `--zipvoice-vocoder=${vocoder}`, `--reference-audio=${ref.audio}`, `--reference-text=${ref.text.replace(/\s+/g, ' ').trim()}`, `--num-steps=${Math.max(1, Math.min(16, ref.steps ?? 4))}`, ...tail];
    }
    if (voices) {
      const model = listFiles(dir, /^model.*\.onnx$/i, 3)[0] ?? listFiles(dir, /\.onnx$/i, 3)[0];
      if (!model || !tokens) throw new Error('That Kokoro download is incomplete. Remove it in Settings → Models and download it again.');
      return [`--kokoro-model=${model}`, `--kokoro-voices=${voices}`, `--kokoro-tokens=${tokens}`, ...(data ? [`--kokoro-data-dir=${data}`] : []), `--kokoro-length-scale=${scale}`, `--sid=${speaker}`, ...tail];
    }
    const model = listFiles(dir, /\.onnx$/i, 3).find((f) => !/encoder|decoder/i.test(f));
    if (!model || !tokens) throw new Error('That voice download is incomplete. Remove it in Settings → Models and download it again.');
    return [`--vits-model=${model}`, `--vits-tokens=${tokens}`, ...(data ? [`--vits-data-dir=${data}`] : []), `--vits-length-scale=${scale}`, `--sid=${speaker}`, ...tail];
  }

  /** Speaks text with a built-in voice; returns the WAV file's path. `ref` = a reference recording for cloning models. */
  async speak(voiceId: string, text: string, o: { speaker?: number; speed?: number; signal?: AbortSignal; ref?: { audio: string; text?: string; steps?: number }; language?: string } = {}): Promise<string> {
    if (this.isZonosVoice(voiceId)) return this.speakZonos(voiceId, text, o);
    const exe = this.exe('sherpa', 'sherpa-onnx-offline-tts');
    const dir = this.voiceDir(voiceId);
    const out = join(this.enginesDir, ENGINE_DIR.sherpa, 'out', `${now().toString(36)}.wav`);
    mkdirSync(dirname(out), { recursive: true });
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 4000);
    if (!clean) throw new Error('There is nothing to say.');
    const args = this.ttsArgs(dir, clean, out, o.speaker ?? 0, o.speed ?? 1, o.ref);
    // sherpa-onnx's programs read their arguments as bytes in the system code page on Windows, then
    // treat them as UTF-8, so "olá" arrived broken (seen on 0.8.0). Pass the text (and a reference
    // transcript) so that the code page conversion yields its UTF-8 bytes.
    if (process.platform === 'win32') {
      const cp = await windowsAnsiCodePage();
      args[args.length - 1] = argForAnsi(args[args.length - 1], cp);
      const i = args.findIndex((x) => x.startsWith('--reference-text='));
      if (i >= 0) args[i] = `--reference-text=${argForAnsi(args[i].slice('--reference-text='.length), cp)}`;
      // espeak-ng (Piper, Kokoro and ZipVoice pronunciations) couldn't read a data folder whose path has a
      // space or an accent on some PCs ("Failed to convert … to token IDs", 0.9.0): give it the short path.
      for (let k = 0; k < args.length; k++) {
        const m = /^(--(?:vits|kokoro|zipvoice)-data-dir=)(.+)$/.exec(args[k]);
        if (m) args[k] = m[1] + await windowsShortPath(m[2]);
      }
    }
    await this.runTool(exe, args, o.signal);
    if (!existsSync(out)) throw new Error('The built-in voice engine finished without making any audio.');
    return out;
  }

  // ── Voice (ZONOS3, 0.44) ─────────────────────────────────────────────
  private zonosServer: Zonos | null = null;
  /** The ZONOS3 server (made on first use: `d` isn't set yet while fields are made). */
  get zonos(): Zonos { return (this.zonosServer ??= new Zonos({ logDir: join(this.enginesDir, ENGINE_DIR.zonos), log: (s) => this.d.log?.(s), fetch: this.d.fetch })); }

  /** Whether a downloaded voice model runs on ZONOS3 (the catalog's zonos3-mini). */
  isZonosVoice(voiceId: string): boolean {
    const m = this.manifest()[voiceId];
    return builtinEngineOf({ kind: 'voice', voice: entryById(m?.entryId ?? voiceId)?.voice }) === 'zonos';
  }

  /** Speaks with ZONOS3: a default voice (`speaker`) or the voice in `ref.audio`. Returns the WAV file's path. */
  async speakZonos(voiceId: string, text: string, o: { speaker?: number; speed?: number; signal?: AbortSignal; ref?: { audio: string }; language?: string }): Promise<string> {
    const exe = this.exe('zonos', 'zonos3-server');
    const modelDir = this.voiceDir(voiceId);
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 4000);
    if (!clean) throw new Error('There is nothing to say.');
    const gpu = /cuda/i.test(this.engines().zonos?.flavour ?? '');
    const wav = await this.zonos.speak({ exe, modelDir, gpu, ffmpeg: this.videoTool('ffmpeg') }, { text: clean, speaker: o.speaker, reference: o.ref?.audio, speed: o.speed, language: o.language, signal: o.signal });
    const out = join(this.enginesDir, ENGINE_DIR.zonos, 'out', `${now().toString(36)}.wav`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, wav);
    return out;
  }

  /** Arguments for sherpa-onnx-offline with a Whisper model folder. */
  sttArgs(dir: string, wav: string, language?: string): string[] {
    const pick = (re: RegExp) => { const all = listFiles(dir, re, 3); return all.find((f) => /int8/i.test(f)) ?? all[0]; };
    const enc = pick(/encoder.*\.onnx$/i);
    const dec = pick(/decoder.*\.onnx$/i);
    const tokens = listFiles(dir, /tokens\.txt$/i, 3)[0];
    if (!enc || !dec || !tokens) throw new Error('That dictation model download is incomplete. Remove it in Settings → Models and download it again.');
    return [`--whisper-encoder=${enc}`, `--whisper-decoder=${dec}`, `--tokens=${tokens}`, ...(language ? [`--whisper-language=${language}`] : []), '--whisper-task=transcribe', '--num-threads=4', wav];
  }

  async transcribe(modelId: string, wav: string, o: { language?: string; signal?: AbortSignal; warm?: boolean } = {}): Promise<string> {
    const exe = this.exe('sherpa', 'sherpa-onnx-offline');
    const args = this.sttArgs(this.voiceDir(modelId), wav, o.language);
    // Calls (and anything that asks for it) use a server that keeps Whisper loaded (0.15.0).
    if (o.warm) {
      const text = await this.stt.transcribe(this.sttServerExe(exe), this.warmSttArgs(args), wav, o.signal).catch((e) => { if ((e as Error).name === 'AbortError') throw e; return null; });
      if (text !== null) return text;
    }
    const out = await this.runTool(exe, args, o.signal);
    return parseSherpaText(out);
  }

  /** Loads Whisper into a warm dictation server ahead of time (a call starting); false when it can't. */
  async warmDictation(modelId: string, language?: string): Promise<boolean> {
    const exe = this.exe('sherpa', 'sherpa-onnx-offline');
    return this.stt.warm(this.sttServerExe(exe), this.warmSttArgs(this.sttArgs(this.voiceDir(modelId), 'x.wav', language)));
  }

  private stt = new SttServers({ freePort, log: (s) => this.d.log?.(s) });
  private sttServerExe = (offline: string) => join(dirname(offline), basename(offline).replace('sherpa-onnx-offline', 'sherpa-onnx-offline-websocket-server'));
  /** The one-off program's arguments without the file, for the server (which takes audio over the socket). */
  private warmSttArgs = (args: string[]) => ['--model-type=whisper', ...args.slice(0, -1).filter((a) => !a.startsWith('--num-threads='))];

  private async runTool(exe: string, args: string[], signal?: AbortSignal): Promise<string> {
    // sherpa-onnx echoes its whole command line first; with long Windows paths that echo filled the
    // error message and hid the cause (0.9.1). Options must come before the text, so insert it first.
    const proc = Bun.spawn([exe, '--print-args=false', ...args], { cwd: dirname(exe), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', windowsHide: true });
    const onAbort = () => { try { proc.kill(); } catch { /* gone */ } };
    signal?.addEventListener('abort', onAbort, { once: true });
    const [out, err] = await Promise.all([new Response(proc.stdout as ReadableStream).text(), new Response(proc.stderr as ReadableStream).text()]);
    const code = await proc.exited;
    signal?.removeEventListener('abort', onAbort);
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    if (code !== 0) throw new Error(`${basename(exe)} failed: ${failureLines(`${out}\n${err}`)}`);
    return `${out}\n${err}`;
  }

  // ── Who said what (0.32) ─────────────────────────────────────────────
  /** Which speaker helper models are downloaded (src/voice/tools.ts). */
  voiceTools(): Record<VoiceToolId, { have: boolean; bytes: number; path: string }> {
    const out = {} as Record<VoiceToolId, { have: boolean; bytes: number; path: string }>;
    for (const id of VOICE_TOOL_IDS) {
      const full = join(this.modelsDir, VOICE_TOOLS[id].path);
      let bytes = 0;
      try { bytes = statSync(full).size; } catch { /* not there */ }
      out[id] = { have: bytes > 0, bytes, path: full };
    }
    return out;
  }

  private voiceDownloads = new Map<VoiceToolId, Promise<string>>();
  /** Downloads a speaker helper model once; an archive is unpacked and only the model is kept. */
  ensureVoiceTool(id: VoiceToolId, o: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<string> {
    const t = VOICE_TOOLS[id];
    const full = join(this.modelsDir, t.path);
    if (existsSync(full) && statSync(full).size > 0) return Promise.resolve(full);
    let hit = this.voiceDownloads.get(id);
    if (!hit) {
      hit = (async () => {
        let last: unknown;
        for (const url of t.urls) {
          const archive = /\.tar\.bz2$/i.test(url);
          const dest = archive ? join(this.modelsDir, '_downloads', `${id}.tar.bz2`) : full;
          try {
            await download(url, dest, { fetch: this.d.fetch, signal: o.signal, onProgress: (x) => o.onProgress?.(x.done, x.total) });
            if (archive) {
              const tmp = join(this.modelsDir, '_downloads', `${id}-unpacked`);
              removeTree(tmp);
              await unpack(dest, tmp);
              const inner = t.inside ? findFile(tmp, [t.inside], 4) : null;
              if (!inner) throw new Error(`${t.inside} wasn't in the download.`);
              mkdirSync(dirname(full), { recursive: true });
              writeFileSync(full, readFileSync(inner));
              removeTree(tmp);
              try { rmSync(dest, { force: true }); } catch { /* temp */ }
            }
            return full;
          } catch (e) {
            last = e;
            if (o.signal?.aborted) throw e;
            try { rmSync(`${dest}.part`, { force: true }); rmSync(dest, { force: true }); } catch { /* keep */ }
          }
        }
        throw new Error(`Lotus couldn't download ${t.purpose} (${t.title}). Check the internet connection and try again. ${(last as Error)?.message ?? ''}`.trim());
      })();
      this.voiceDownloads.set(id, hit);
      hit.finally(() => this.voiceDownloads.delete(id)).catch(() => undefined);
    }
    return hit;
  }

  /** sherpa-onnx's speaker finder, next to its other programs (in every 1.x release since 1.10). */
  private diarizeExe(): string {
    const offline = this.exe('sherpa', 'sherpa-onnx-offline');
    const name = `sherpa-onnx-offline-speaker-diarization${/\.exe$/i.test(offline) ? '.exe' : ''}`;
    const p = join(dirname(offline), name);
    if (!existsSync(p)) throw new Error('This copy of sherpa-onnx can\'t tell speakers apart. Update it in Settings → Models (Lotus Engines).');
    return p;
  }

  /**
   * Who talks when in a 16 kHz mono WAV: speaker turns from sherpa-onnx (pyannote segmentation + CAM++
   * voice prints). `speakers` fixes how many there are (0 = let it decide). Runs on the processor.
   */
  async diarize(wav: string, o: { speakers?: number; signal?: AbortSignal; onTool?: (id: VoiceToolId, done: number, total: number) => void } = {}): Promise<SpeakerTurn[]> {
    const exe = this.diarizeExe();
    const seg = await this.ensureVoiceTool('speaker-seg', { signal: o.signal, onProgress: (d, t) => o.onTool?.('speaker-seg', d, t) });
    const emb = await this.ensureVoiceTool('speaker-emb', { signal: o.signal, onProgress: (d, t) => o.onTool?.('speaker-emb', d, t) });
    const n = Math.max(0, Math.min(12, Math.round(o.speakers ?? 0)));
    const args = [`--segmentation.pyannote-model=${seg}`, `--embedding.model=${emb}`, '--segmentation.num-threads=2', '--embedding.num-threads=2',
      ...(n ? [`--clustering.num-clusters=${n}`] : ['--clustering.cluster-threshold=0.9']), wav];
    return parseTurns(await this.runTool(exe, args, o.signal));
  }

  /** Stops everything this manager started (the core is shutting down). */
  shutdown() { this.clearShareTimer(); this.stopChat(false); this.stt.stopAll(); for (const c of this.ctrls.values()) c.abort(); }

  // ── 0.42 Share chat with my network ──────────────────────────────────
  /** The saved sharing settings while sharing is on; null when it is off. */
  shareSettings(): ShareSettings | null { const s = readShare(this.d.kvGet); return s.enabled ? s : null; }

  /** The model to share: the one picked in Settings, else the chat model, else the first chat model downloaded. */
  shareModel(s: ShareSettings): string {
    const chat = this.installed().filter((m) => m.kind === 'chat' && m.gguf);
    if (s.model && chat.some((m) => m.id === s.model)) return s.model;
    let sel = '';
    try { sel = String(JSON.parse(this.d.kvGet('lotus.settings.v1') || '{}').selectedModel ?? ''); } catch { /* none */ }
    return chat.find((m) => m.id === sel)?.id ?? chat[0]?.id ?? '';
  }

  /**
   * Refuses images that would stop the chat shared with the network without the person's yes, before
   * anything is saved (no empty generation folder is left behind).
   */
  async checkImagesMayRun(agreed: boolean): Promise<void> {
    if (agreed || !this.shareSettings()) return;
    const m = await this.machine();
    if (m.vramGb > 0 && (m.unified ? m.vramGb <= 32 : m.vramGb < 16)) throw new Error(SHARE_PAUSE_NEEDED);
  }

  /** The port sharing uses (the running server's, else the saved one). */
  shareStatusPort(): number { return this.sharedCfg?.port ?? readShare(this.d.kvGet).port; }

  /** The chat model Lotus really uses for `model` right now (the shared one while sharing). */
  chatModelFor(model: string): string { const s = this.shareSettings(); return s ? this.shareModel(s) || model : model; }

  /**
   * Starts, restarts or stops the shared server to match the saved settings. Called when the core starts
   * (so Start with Windows brings it back), whenever the settings change, and to retry after a failure.
   */
  async applyShare(): Promise<ShareStatus> {
    this.clearShareTimer();
    const s = this.shareSettings();
    if (!s) {
      this.shareRun.error = undefined; this.shareRun.restarts = 0; this.shareRun.tries = 0;
      if (this.shareRun.paused) { this.shareRun.paused = false; this.shareRun.resume(); }
      if (this.chat.shared) { this.d.log?.('chat sharing with the network: off'); this.stopChat(); }
      this.emitShare();
      return this.shareStatus();
    }
    // A key is made once, the first time sharing is turned on; the model is written down so it is clear which one is shared.
    const key = shareKeyOk(s.key) ? s.key : newShareKey();
    const model = this.shareModel(s);
    if (key !== s.key || (model && model !== s.model)) this.d.kvSet(SHARE_KEY, JSON.stringify({ ...s, key, model: model || s.model }));
    if (!this.shareRun.paused) {
      try { await this.ensureShared(); this.shareRun.error = undefined; this.shareRun.tries = 0; }
      catch (e) {
        this.shareRun.error = (e as Error)?.message || String(e);
        this.d.log?.(`chat sharing with the network: couldn't start the engine: ${this.shareRun.error.slice(0, 300)}`);
        this.retryShare();
      }
    }
    this.emitShare();
    return this.shareStatus();
  }

  /** The shared server's address on this computer, started (with the shared settings) when it isn't running. */
  private ensureShared(): Promise<string> {
    const s = this.shareSettings();
    if (!s) return Promise.reject(new Error('Chat sharing is off.'));
    const cfg: SharedCfg = { model: this.shareModel(s), port: s.port, ctx: s.ctx, key: s.key };
    if (!cfg.model) return Promise.reject(new Error('There is no chat model to share yet. Download one in Settings → Models.'));
    if (!shareKeyOk(cfg.key)) return Promise.reject(new Error('Sharing has no key yet. Turn sharing off and on again in Settings → Models.'));
    if (this.chat.state === 'ready' && this.chat.shared && this.chatProc?.exitCode === null && this.chat.url && sameCfg(this.sharedCfg, cfg)) return Promise.resolve(this.chat.url);
    if (this.chatStarting && this.chat.shared && this.chat.model === cfg.model && this.chat.port === cfg.port && this.chat.ctx === cfg.ctx) return this.chatStarting;
    this.chatStarting = (async () => {
      // Right after the old server stopped, Windows can hold its port for a moment: try a few times.
      for (let i = 0; ; i++) {
        try { return await this.startChat(cfg.model, { share: cfg }); }
        catch (e) { if (i >= 4 || !/already used by another program/.test((e as Error)?.message ?? '') || !this.shareSettings()) throw e; await Bun.sleep(2000); }
      }
    })().finally(() => { this.chatStarting = null; });
    return this.chatStarting;
  }

  /** Starts the shared server again when it stops on its own (a crash, a driver reset). Stopping it on purpose clears chatProc first. */
  private watchShared(proc: Subprocess, model: string, url: string) {
    void proc.exited.then((code) => {
      if (this.chatProc !== proc) return;
      this.chatProc = null;
      this.sharedCfg = null;
      releaseEngine(url);
      this.shareRun.restarts++;
      this.chat = { state: 'error', model, shared: true, error: `The shared chat engine stopped (exit code ${code}). Lotus is starting it again.` };
      this.d.log?.(`llama-server (shared with the network) stopped on its own (exit code ${code}); starting it again`);
      this.emit();
      this.retryShare();
    });
  }

  private retryShare() {
    this.clearShareTimer();
    if (!this.shareSettings() || this.shareRun.paused) return;
    const wait = SHARE_BACKOFF[Math.min(this.shareRun.tries, SHARE_BACKOFF.length - 1)];
    this.shareRun.tries++;
    this.shareRun.timer = setTimeout(() => { this.shareRun.timer = null; void this.applyShare(); }, wait);
    (this.shareRun.timer as { unref?: () => void }).unref?.();
  }

  private clearShareTimer() { if (this.shareRun.timer) { clearTimeout(this.shareRun.timer); this.shareRun.timer = null; } }

  /**
   * Images on a smaller graphics card: stops the shared server until they are done, but only when the
   * person agreed (the Images page asks). Anything else that would stop it is refused with a message.
   */
  private async pauseShare(agreed: boolean, what: 'images'): Promise<boolean> {
    if (!agreed) throw new Error(SHARE_PAUSE_NEEDED);
    this.clearShareTimer();
    if (!this.shareRun.paused) {
      this.shareRun.paused = true;
      this.shareRun.resumed = new Promise<void>((done) => { this.shareRun.resume = done; });
    }
    this.d.log?.(`chat sharing with the network: paused while ${what} are made`);
    this.emitShare();
    await this.stopChatAndWait();
    return true;
  }

  /** The images are done (or failed, or were stopped): the shared server starts again. */
  private resumeShare() {
    if (!this.shareRun.paused) return;
    this.shareRun.paused = false;
    this.shareRun.resume();
    this.d.log?.('chat sharing with the network: starting again after the images');
    void this.applyShare();
  }

  /** What Settings shows: on or off, running or not, the addresses to type into the other computer. Never the key. */
  async shareStatus(): Promise<ShareStatus> {
    const s = readShare(this.d.kvGet);
    const mc = await this.machine().catch(() => null);
    const live = this.chat.shared && this.sharedCfg ? this.sharedCfg : null;
    const state: ShareStatus['state'] = !s.enabled ? 'off'
      : this.shareRun.paused ? 'paused'
      : this.chat.shared && this.chat.state === 'ready' ? 'ready'
      : this.shareRun.error && !this.chatStarting ? 'error'
      : 'starting';
    const error = s.enabled ? this.shareRun.error ?? (this.chat.shared && this.chat.state === 'error' ? this.chat.error : undefined) : undefined;
    return {
      enabled: s.enabled, state, model: s.enabled ? (live?.model ?? this.shareModel(s)) : s.model, port: live?.port ?? s.port, ctx: live?.ctx ?? s.ctx,
      addresses: shareAddresses(live?.port ?? s.port), ...(error && state !== 'ready' ? { error } : {}),
      pausesImages: !!mc && mc.vramGb > 0 && (mc.unified ? mc.vramGb <= 32 : mc.vramGb < 16), restarts: this.shareRun.restarts,
    };
  }

  private emitShare() { void this.shareStatus().then((status) => this.d.broadcast({ type: 'share', status })).catch(() => undefined); }

  /** Size of every image setup's needed files (for the Models page). */
  sizeFor = sizeFor;
}

/** 0.38: does this sd-cli write a preview while it works (stable-diffusion.cpp's --preview switches)? */
export const sdcppPreview = (help: string) => /--preview-path/.test(help) && /--preview\b/.test(help);

/**
 * Reads sd-cli's preview file when it changed, at most about twice a second, as a data: URL for the
 * window. Undefined when there is nothing new.
 */
export function previewSender(path: string, minGapMs = 450): () => string | undefined {
  let lastMtime = 0, lastSent = 0;
  return () => {
    try {
      const st = statSync(path);
      if (st.mtimeMs === lastMtime || Date.now() - lastSent < minGapMs || st.size < 64) return undefined;
      lastMtime = st.mtimeMs; lastSent = Date.now();
      return `data:image/png;base64,${readFileSync(path).toString('base64')}`;
    } catch { return undefined; }
  };
}
