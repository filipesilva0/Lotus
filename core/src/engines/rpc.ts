// The core API for the built-in engines and the Models page (session 17).
//
//   machine_info                                → OS, GPU, video memory
//   builtin_status                              → engines, jobs, chat server
//   builtin_install { engine }                  → { jobId }     (llama | sd | sherpa)
//   builtin_remove  { engine }
//   models_installed                            → { models, imageFiles, modelsDir }
//   models_install { id }                       → { jobId }     (a catalog entry, src/models/library.ts)
//   models_install_custom { source, kind, folder?, title? } → { jobId }
//   hf_inspect { source }                       → HfInspect   (0.28: every size of a GGUF repo, with the one to suggest)
//   hf_search { q }                             → HfHit[]     (0.28: GGUF models on Hugging Face)
//   models_remove { id } · image_file_remove { folder, file }
//   job_cancel { jobId }
//   chat_ensure { model, ctx? }                 → { url }       (starts llama-server with that model)
//   chat_stop                                   (refused while chat is shared with the network)
//   share_status                                → ShareStatus (0.42: Share chat with my network; settings in kv lotus.share.v1)
//   share_firewall                              → { windows, allowed }   (0.42: is the port open in Windows Firewall?)
//   share_firewall_allow                        → { windows, allowed }   adds the inbound rule (Windows asks for permission)
//   chat_pair_fit { a, b, ctx }                 → { fits, needMb, budgetMb, reason? }   (0.29 Compare: room for two models at once?)
//   chat_pair { a, b, ctx }                     → { urls: [a, b] | null, reason? }   starts both when they fit
//   chat_side_stop                              stops the second server
//   comfy_link_models { root? }                 → { files }   (ComfyUI reads Lotus Studio/Models/image)
//   image_builtin { profile, prompt, … dir?, refs?, genId, pauseShare? } → { images: MediaRow[], references, dir, … }   events { type: 'builtin-image', genId, step, total }
//                                               (0.9.5: everything goes in Images/<dir>/ as Reference N and Output N)
//   image_cancel { genId }
//   image_tools                                 → { [id]: { have, bytes } }   (0.30: AI upscaler, background remover)
//   image_tool_ensure { id, genId? }            downloads a helper model once; events { type: 'image-tool', id, genId, done, total }
//   image_upscale { path | data, model: 'photo' | 'drawing', dir?, name?, genId } → { image: MediaRow, dir, sec }   (×4, Real-ESRGAN)
//   image_builtin also takes start, mask (painting over / extending) and seamless (0.30), and guide { kind, image, strength, file? } (0.31)
//   tts_builtin { voice, text, speaker?, speed?, reference?, referenceText?, steps?, language? } → MediaRow (audio)   (reference: a media path, for cloning voices; language: ZONOS3)
//   stt_speakers { path, speakers? } → { turns: { start, end, speaker }[] }   (0.32: who said what; downloads two small models once)
//   voice_tools → { [id]: { have, bytes } }
//   stt_builtin { model, path, language?, warm? } → { text }    (path: a media file, e.g. Audio/2026-11/x.wav; warm: keep Whisper loaded)
//   stt_warm    { model, language? }             → boolean     (loads Whisper ahead of a call)
//   gsv_status  { dir }  → { folderOk, running, startedByLotus, error? }   GPT-SoVITS (optional voice engine)
//   gsv_start   { dir }  / gsv_stop {}
//   gsv_offer   {}       → { name, bytes, needs, supported, why? }   the package a one-click install would get (0.22)
//   gsv_install {}       → { jobId }   downloads and unpacks it (Windows); the job's target is 'gptsovits'
//   gsv_remove  {}       removes the one Lotus installed (a folder you picked is only forgotten)
//   tts_gptsovits { dir, text, reference, referenceText?, language?, speed? } → MediaRow (audio)

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Db } from '../db';
import { cleanDir, newImageFolder, resolveMedia, saveMedia } from '../media';
import type { BuiltinId } from './assets';
import type { Builtins } from './manager';
import type { ImageFolder, ImageProfile, LoraUse } from '../../../src/models/imageProfiles';
import { tagWav } from '../../../src/lib/wavTag';
import { FAMILIES, settingsFor, sizeFor } from '../../../src/models/imageProfiles';
import type { ModelKind } from '../../../src/models/library';
import { comfyDesktopConfigDir, linkComfy } from './comfyLink';
import { GptSovits } from './gptsovits';
import { gsvOffer } from './gsvInstall';
import { join } from 'node:path';
import { isImageTool, type ImageToolId } from '../../../src/images/tools';
import { ENGINE_KEY } from './engineKey';
import { allowFirewall, firewallStatus } from './firewall';
import { GUIDE_KINDS, GUIDE_STRENGTH, guideSupport, guideToolFor, isUnionFile, NO_GUIDES, UNION_TYPE, type GuideKind } from '../../../src/images/guides';

type Json = Record<string, unknown>;
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const ENGINES: BuiltinId[] = ['llama', 'sd', 'sherpa', 'ffmpeg', 'zonos'];
const KINDS: ModelKind[] = ['chat', 'image', 'voice', 'dictation'];
const FOLDERS: ImageFolder[] = ['checkpoints', 'diffusion_models', 'text_encoders', 'vae', 'loras', 'controlnet'];

const imageRuns = new Map<string, AbortController>();

export interface ImageArgs {
  profile: ImageProfile; prompt: string; negative?: string; aspect?: string; width?: number; height?: number;
  seed?: number | null; count?: number; steps?: number; cfg?: number; sampler?: string; scheduler?: string;
  loras?: LoraUse[]; init?: string; strength?: number; genId?: string;
  /** Folder under Images/ for this generation (from an earlier run); a new one is made when missing. */
  dir?: string;
  /** Reference images: a saved media path, or { data: base64, mime }. */
  refs?: (string | { data: string; mime?: string })[];
  /** 0.30: the picture to start from on every model (painting over part of it, extending it), saved as a Reference. */
  start?: string | { data: string; mime?: string };
  /** 0.30: with `start`, the area to redraw (white) and to keep (black), as a PNG. */
  mask?: string | { data: string; mime?: string };
  /** 0.30: a pattern that repeats with no seams. */
  seamless?: boolean;
  /**
   * 0.31: a guide (ControlNet): what kind, its picture, how closely to follow it, and optionally a
   * guide model file the user added (Models/image/controlnet) instead of the one Lotus downloads.
   */
  guide?: { kind: GuideKind; image: string | { data: string; mime?: string }; strength?: number; file?: string };
}

/** Reference images as bytes, from saved files or uploads. */
function refBytes(studio: string, refs: ImageArgs['refs']): { body: Uint8Array; mime: string }[] {
  const out: { body: Uint8Array; mime: string }[] = [];
  for (const r of (refs ?? []).slice(0, 8)) {
    if (typeof r === 'string') {
      const full = resolveMedia(studio, r);
      if (!full || !existsSync(full)) throw new Error('A reference image is missing or outside the Lotus Studio folder.');
      out.push({ body: readFileSync(full), mime: 'image/png' });
    } else if (r && typeof r.data === 'string') {
      out.push({ body: Buffer.from(r.data.replace(/^data:[^,]*,/, ''), 'base64'), mime: str(r.mime, 'image/png') });
    }
  }
  return out;
}

/** Runs one built-in image job and saves the images as media files. Shared with image.generate. */
export async function builtinImage(b: Builtins, db: Db, studio: string, a: ImageArgs, o: { signal?: AbortSignal; onProgress?: (step: number, total: number, preview?: string) => void; onTool?: (id: string, done: number, total: number) => void; /** 0.42: the person agreed to pause the chat shared with the network. */ pauseShare?: boolean } = {}) {
  const p = a.profile;
  if (!p || !p.family || !p.files) throw new Error('Pick an image model first.');
  await b.checkImagesMayRun(o.pauseShare === true);
  const s = settingsFor(p);
  const size = a.width && a.height ? { width: a.width, height: a.height } : sizeFor(a.aspect ?? '1:1', p);
  const seed = typeof a.seed === 'number' && a.seed >= 0 ? Math.floor(a.seed) : Math.floor(Math.random() * 2 ** 31);
  // One folder per generation: Images/<name from the prompt>/Reference N and Output N (0.9.5).
  const want = cleanDir(a.dir);
  const dir = want && existsSync(join(studio, 'Images', want)) ? want : newImageFolder(studio, a.prompt);
  // FLUX.2 takes several reference images; other models start from the first one (image to image),
  // so only the images the model really uses are kept as references.
  const multi = !!FAMILIES[p.family]?.refImages;
  const given = [...(a.init ? [a.init] : []), ...(a.refs ?? [])];
  const references: string[] = [];
  for (const r of refBytes(studio, multi ? given : given.slice(0, 1))) {
    const path = (await saveMedia(db, studio, r.body, r.mime, 'Reference', new Date(), { dir, numbered: true, reuse: true })).path;
    if (!references.includes(path)) references.push(path);
  }
  const refFiles = references.map((r) => resolveMedia(studio, r)!);
  let init = !multi ? refFiles[0] : undefined;
  // 0.30: an explicit start picture (painting over or extending) is used on every model, with its mask.
  let mask: string | undefined;
  const cleanup: string[] = [];
  if (a.start) {
    const [st] = refBytes(studio, [a.start]);
    const path = (await saveMedia(db, studio, st.body, st.mime, 'Reference', new Date(), { dir, numbered: true, reuse: true })).path;
    if (!references.includes(path)) references.push(path);
    init = resolveMedia(studio, path)!;
    if (a.mask) {
      const [mk] = refBytes(studio, [a.mask]);
      mkdirSync(join(studio, 'Engines'), { recursive: true });
      mask = join(studio, 'Engines', `mask-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.png`);
      writeFileSync(mask, mk.body);
      cleanup.push(mask);
    }
  }
  // 0.31: a guide. Its model is downloaded the first time (SD 1.5: one per kind; SDXL: one for all).
  let control: { net: string; image: string; strength: number; type?: string } | undefined;
  if (a.guide) {
    const kind = a.guide.kind;
    if (!GUIDE_KINDS.some((k) => k.id === kind)) throw new Error('Unknown kind of guide.');
    let net: string;
    const own = str(a.guide.file);
    if (own) {
      if (own.includes('..')) throw new Error('That guide file is outside the Models folder.');
      net = b.imagePath('controlnet', own);
      if (!existsSync(net)) throw new Error(`The guide file ${own} is no longer in Models/image/controlnet.`);
    } else {
      const tool = guideToolFor(p.family, kind);
      if (!tool) throw new Error(guideSupport(p.family) === 'own-file' ? 'Z-Image needs a Z-Image guide file: add it in Settings → Models as a Guide (ControlNet), then pick it in the guide window.' : NO_GUIDES);
      net = await b.ensureImageTool(tool, { signal: o.signal, onProgress: (done, total) => o.onTool?.(tool, done, total) });
    }
    const [g] = refBytes(studio, [a.guide.image]);
    if (!g?.body.length) throw new Error('The guide picture is missing.');
    // Kept next to the pictures it made, so the generation's folder shows what steered it.
    const saved = await saveMedia(db, studio, g.body, g.mime, 'Guide', new Date(), { dir, numbered: true, reuse: true });
    const type = p.family === 'sdxl' && (!own || isUnionFile(own)) ? UNION_TYPE[kind] : undefined;
    control = { net, image: resolveMedia(studio, saved.path)!, strength: Math.max(0, Math.min(2, typeof a.guide.strength === 'number' ? a.guide.strength : GUIDE_STRENGTH[kind])), type };
  }
  const t0 = Date.now();
  const files = await b.generateImage(p, {
    prompt: a.prompt, negative: a.negative, width: size.width, height: size.height, seed, count: Math.max(1, Math.min(4, a.count ?? 1)),
    steps: s.locked ? s.steps : (a.steps ?? s.steps), cfg: s.locked ? s.cfg : (a.cfg ?? s.cfg), sampler: s.locked ? s.sampler : (a.sampler ?? s.sampler), scheduler: s.locked ? s.scheduler : (a.scheduler ?? s.scheduler),
    init, strength: init ? a.strength : undefined, refs: multi ? refFiles : undefined, mask, control,
  }, { signal: o.signal, onProgress: o.onProgress, loras: a.loras, seamless: a.seamless === true, pauseShare: o.pauseShare === true }).finally(() => { for (const f of cleanup) { try { rmSync(f, { force: true }); } catch { /* temp */ } } });
  const images = [];
  for (const f of files) images.push(await saveMedia(db, studio, readFileSync(f), 'image/png', 'Output', new Date(), { dir, numbered: true }));
  b.cleanOutputs(files);
  return { images, references, dir, seed, width: size.width, height: size.height, sec: Math.round((Date.now() - t0) / 100) / 10, steps: s.locked ? s.steps : (a.steps ?? s.steps), cfg: s.locked ? s.cfg : (a.cfg ?? s.cfg) };
}

/** GPT-SoVITS, when a voice uses it (0.15.0). One per core. */
let gsv: GptSovits | null = null;
export const gptSovits = (studio: string) => (gsv ??= new GptSovits({ tempDir: join(studio, 'Engines', 'GPT-SoVITS-temp') }));
/** Stops the GPT-SoVITS server Lotus started (the core is shutting down). */
export const stopGptSovits = () => gsv?.stop();

export async function builtinRpc(b: Builtins, db: Db, studio: string, method: string, a: Json, broadcast: (e: Json) => void): Promise<{ found: boolean; value?: unknown }> {
  const engine = (): BuiltinId => { const e = str(a.engine) as BuiltinId; if (!ENGINES.includes(e)) throw new Error(`Unknown engine ${a.engine}.`); return e; };
  switch (method) {
    case 'machine_info': return { found: true, value: await b.machine() };
    case 'builtin_status': return { found: true, value: b.status() };
    case 'builtin_install': return { found: true, value: { jobId: b.installEngine(engine()) } };
    case 'builtin_remove': return { found: true, value: b.removeEngine(engine()) };
    case 'models_installed': return { found: true, value: { models: b.installed(), imageFiles: b.imageFiles(), modelsDir: b.modelsDir } };
    case 'models_install': return { found: true, value: { jobId: b.installModel(str(a.id)) } };
    case 'models_install_custom': {
      const kind = str(a.kind) as ModelKind;
      if (!KINDS.includes(kind)) throw new Error('Say what kind of model it is (chat, image, voice or dictation).');
      const folder = str(a.folder) as ImageFolder;
      return { found: true, value: { jobId: b.installCustom({ source: str(a.source), kind, folder: FOLDERS.includes(folder) ? folder : undefined, title: str(a.title) || undefined }) } };
    }
    // 0.28: every size of a Hugging Face model before downloading, and searching Hugging Face.
    case 'hf_inspect': return { found: true, value: await b.inspectHf(str(a.source)) };
    case 'hf_search': return { found: true, value: await b.searchHf(str(a.q)) };
    case 'models_remove': return { found: true, value: b.removeModel(str(a.id)) };
    case 'image_file_remove': return { found: true, value: b.removeImageFile(str(a.folder) as ImageFolder, str(a.file)) };
    case 'job_cancel': return { found: true, value: b.cancel(str(a.jobId)) };
    // 0.39: the key the engine requires goes with its address (the app adds it to its requests).
    case 'chat_ensure': return { found: true, value: { url: await b.ensureChat(str(a.model), { ctx: num(a.ctx, 0), auto: a.auto === true }), key: ENGINE_KEY } };
    // The context Auto would give this model now (Settings → Chat shows it).
    case 'chat_fit': return { found: true, value: await b.chatFit(str(a.model)) };
    // 0.42: the server shared with the network is never stopped from here (turn sharing off instead).
    case 'chat_stop': return { found: true, value: b.shareSettings() ? false : b.stopChat() };
    case 'share_status': return { found: true, value: await b.shareStatus() };
    case 'share_firewall': return { found: true, value: await firewallStatus(b.shareStatusPort()) };
    case 'share_firewall_allow': return { found: true, value: await allowFirewall(b.shareStatusPort()) };
    case 'chat_pair_fit': return { found: true, value: await b.pairFit(str(a.a), str(a.b), num(a.ctx, 8192)) };
    case 'chat_pair': return { found: true, value: { ...(await b.ensurePair(str(a.a), str(a.b), num(a.ctx, 8192))), key: ENGINE_KEY } };
    case 'chat_side_stop': return { found: true, value: b.stopSide() };
    // Lets ComfyUI read Lotus Studio/Models/image (root = ComfyUI's own folder, if known).
    case 'comfy_link_models': return { found: true, value: { files: linkComfy(join(b.modelsDir, 'image'), { root: str(a.root) || undefined, desktopConfigDir: a.desktop === false ? undefined : comfyDesktopConfigDir() }) } };
    case 'image_builtin': {
      const genId = str(a.genId) || `g${Date.now().toString(36)}`;
      const ctrl = new AbortController();
      imageRuns.set(genId, ctrl);
      try {
        const r = await builtinImage(b, db, studio, a as unknown as ImageArgs, { pauseShare: a.pauseShare === true, signal: ctrl.signal, onProgress: (step, total, preview) => broadcast({ type: 'builtin-image', genId, step, total, ...(preview ? { preview } : {}) }), onTool: (id, done, total) => broadcast({ type: 'image-tool', id, genId, done, total }) });
        return { found: true, value: r };
      } finally { imageRuns.delete(genId); }
    }
    case 'image_cancel': { imageRuns.get(str(a.genId))?.abort(); return { found: true, value: true }; }
    // 0.30: helper models (AI upscaler, background remover), downloaded the first time a tool needs one.
    case 'image_tools': {
      const t = b.imageTools();
      return { found: true, value: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { have: v.have, bytes: v.bytes }])) };
    }
    case 'image_tool_ensure': {
      const id = str(a.id);
      if (!isImageTool(id)) throw new Error(`Unknown image tool ${a.id}.`);
      const genId = str(a.genId);
      const ctrl = new AbortController();
      if (genId) imageRuns.set(genId, ctrl);
      try {
        await b.ensureImageTool(id, { signal: ctrl.signal, onProgress: (done, total) => broadcast({ type: 'image-tool', id, genId, done, total }) });
        return { found: true, value: true };
      } finally { if (genId) imageRuns.delete(genId); }
    }
    // 0.30: makes a picture 4× bigger with Real-ESRGAN and saves it in the generation's folder.
    case 'image_upscale': {
      const model: ImageToolId = str(a.model) === 'drawing' ? 'esrgan-drawing' : 'esrgan-photo';
      const genId = str(a.genId) || `u${Date.now().toString(36)}`;
      const ctrl = new AbortController();
      imageRuns.set(genId, ctrl);
      const tmp: string[] = [];
      try {
        const t0 = Date.now();
        const weights = await b.ensureImageTool(model, { signal: ctrl.signal, onProgress: (done, total) => broadcast({ type: 'image-tool', id: model, genId, done, total }) });
        let input = str(a.path) ? resolveMedia(studio, str(a.path)) : null;
        if (str(a.path) && (!input || !existsSync(input))) throw new Error('That picture is missing or outside the Lotus Studio folder.');
        if (!input) {
          const [body] = refBytes(studio, [{ data: str(a.data), mime: 'image/png' }]);
          if (!body?.body.length) throw new Error('Pick a picture to upscale.');
          const dirTmp = join(studio, 'Engines');
          mkdirSync(dirTmp, { recursive: true });
          input = join(dirTmp, `upscale-in-${Date.now().toString(36)}.png`);
          writeFileSync(input, body.body);
          tmp.push(input);
        }
        const out = await b.upscaleImage(input, weights, { signal: ctrl.signal, onProgress: (step, total) => broadcast({ type: 'builtin-image', genId, step, total }) });
        const want = cleanDir(str(a.dir));
        const dir = want && existsSync(join(studio, 'Images', want)) ? want : newImageFolder(studio, str(a.name) || 'Upscaled');
        const image = await saveMedia(db, studio, readFileSync(out), 'image/png', 'Output', new Date(), { dir, numbered: true });
        b.cleanOutputs([out]);
        return { found: true, value: { image, dir, sec: Math.round((Date.now() - t0) / 100) / 10 } };
      } finally {
        imageRuns.delete(genId);
        for (const f of tmp) { try { rmSync(f, { force: true }); } catch { /* temp */ } }
      }
    }
    case 'tts_builtin': {
      let ref: { audio: string; text?: string; steps?: number } | undefined;
      if (str(a.reference)) {
        const audio = resolveMedia(studio, str(a.reference));
        if (!audio) throw new Error('That voice\'s recording is outside the Lotus Studio folder.');
        ref = { audio, text: str(a.referenceText) || undefined, steps: a.steps === undefined ? undefined : num(a.steps, 0) || undefined };
      }
      const wav = await b.speak(str(a.voice), str(a.text), { speaker: num(a.speaker, 0), speed: num(a.speed, 1), ref, language: str(a.language) || undefined });
      try { return { found: true, value: await saveMedia(db, studio, tagWav(new Uint8Array(readFileSync(wav))), 'audio/wav', str(a.text).slice(0, 30) || 'speech') }; }
      finally { try { rmSync(wav, { force: true }); } catch { /* temp */ } }
    }
    case 'stt_builtin': {
      const full = resolveMedia(studio, str(a.path));
      if (!full) throw new Error('That recording is outside the Lotus Studio folder.');
      const text = await b.transcribe(str(a.model), full, { language: str(a.language) || undefined, warm: a.warm === true });
      if (a.keep !== true) { try { rmSync(full, { force: true }); db.sql.query('DELETE FROM media WHERE path = ?').run(str(a.path)); } catch { /* keep */ } }
      return { found: true, value: { text } };
    }
    case 'gsv_status': return { found: true, value: await gptSovits(studio).status(str(a.dir)) };
    case 'gsv_start': await gptSovits(studio).start(str(a.dir)); return { found: true, value: true };
    case 'gsv_stop': gptSovits(studio).stop(); return { found: true, value: true };
    case 'gsv_offer': return { found: true, value: await gsvOffer({ fetch: b.fetchFn, hfBase: b.hfBase, machine: await b.machine() }) };
    case 'gsv_install': return { found: true, value: { jobId: b.installGptSovits(() => gptSovits(studio).stop()) } };
    case 'gsv_remove': return { found: true, value: b.removeGptSovits(() => gptSovits(studio).stop()) };
    case 'tts_gptsovits': {
      const ref = resolveMedia(studio, str(a.reference));
      if (!ref) throw new Error('This voice has no recording yet. Add one in Voice → Voices.');
      const wav = await gptSovits(studio).speak({ dir: str(a.dir), text: str(a.text), refAudio: ref, refText: str(a.referenceText) || undefined, lang: str(a.language) || undefined, speed: a.speed === undefined ? undefined : num(a.speed, 1) });
      return { found: true, value: await saveMedia(db, studio, tagWav(new Uint8Array(wav)), 'audio/wav', str(a.text).slice(0, 30) || 'speech') };
    }
    // 0.32: who said what. path: a 16 kHz mono WAV in Lotus Studio (deleted after unless keep).
    case 'voice_tools': {
      const t = b.voiceTools();
      return { found: true, value: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { have: v.have, bytes: v.bytes }])) };
    }
    case 'stt_speakers': {
      const full = resolveMedia(studio, str(a.path));
      if (!full) throw new Error('That recording is outside the Lotus Studio folder.');
      const genId = str(a.genId);
      try {
        const turns = await b.diarize(full, { speakers: num(a.speakers, 0), onTool: (id, done, total) => broadcast({ type: 'voice-tool', id, genId, done, total }) });
        return { found: true, value: { turns } };
      } finally {
        if (a.keep !== true) { try { rmSync(full, { force: true }); db.sql.query('DELETE FROM media WHERE path = ?').run(str(a.path)); } catch { /* keep */ } }
      }
    }
    case 'stt_warm': return { found: true, value: await b.warmDictation(str(a.model), str(a.language) || undefined).catch(() => false) };
    default: return { found: false };
  }
}
