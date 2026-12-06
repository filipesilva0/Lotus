// Images from Lotus's own engine (stable-diffusion.cpp in the core, session 17). The core runs sd-cli
// with every file of the chosen image setup and saves the results in Lotus Studio/Images; this file
// asks for a run and loads the images back for the Images page.

import { loadMedia, onCoreEvent, rpc, type SavedMedia } from '../lib/core';
import { fileToBase64 } from './ollamaService';
import type { ImageProfile, LoraUse } from '../models/imageProfiles';
import type { ComfyBatch } from './comfyService';
import type { GuideKind } from '../images/guides';
import { IMAGE_TOOLS, isImageTool } from '../images/tools';
import { refreshShare, shareNow } from '../lib/share';
import { confirmAlert } from '../components/common/Alerts';

/**
 * 0.42: while chat is shared with the network, making images on a graphics card under 16 GB stops the
 * shared model until they are done. Ask first: 'none' = nothing to pause, 'yes' / 'no' = the answer.
 */
let agreedAt = 0;
async function agreeToPauseSharing(): Promise<'none' | 'yes' | 'no'> {
  await refreshShare();
  const s = shareNow();
  if (!s?.enabled || !s.pausesImages) return 'none';
  // One answer covers a whole job (hires fix, grids and batches run several passes in a row).
  if (Date.now() - agreedAt < 60_000) return 'yes';
  return (await confirmAlert({ title: 'Pause sharing to make images?', message: "This pauses the clinic's AI until the images are done. Sharing starts again by itself afterwards, also if the images fail or you stop them.", confirm: 'Make Images', cancel: 'Not Now' })) ? 'yes' : 'no';
}

export interface BuiltinImageInput {
  prompt: string; negative?: string; width: number; height: number; seed?: number; count?: number;
  steps: number; cfg: number; sampler?: string; scheduler?: string; loras?: LoraUse[];
  /** Image to image: a reference image and how much of it to keep (0.65 = change a fair bit). */
  reference?: Blob | string; strength?: number;
  /** More reference images (FLUX.2 uses them all; other models start from the first). */
  references?: (Blob | string)[];
  /** The generation's folder under Images/ (0.9.5); the core makes one when it is missing. */
  dir?: string;
  /** 0.30: start from this picture on every model, redrawing only the white part of `mask`. */
  start?: Blob | string; mask?: Blob;
  /** 0.30: a pattern that repeats with no seams. */
  seamless?: boolean;
  /** 0.31: a guide (ControlNet) fitted to width×height, how closely to follow it, and an optional own guide file. */
  guide?: { kind: GuideKind; image: Blob; strength: number; file?: string };
}

const asRef = async (r: Blob | string) => (typeof r === 'string' ? r : { data: await fileToBase64(r), mime: r.type || 'image/png' });

export type BuiltinBatch = ComfyBatch & { items: { blob: Blob; url: string; file: string }[]; dir?: string };

export async function builtinGenerate(profile: ImageProfile, i: BuiltinImageInput, o: { signal: AbortSignal; onStep?: (step: number, total: number, preview?: string) => void; onNote?: (text: string) => void }): Promise<BuiltinBatch> {
  const sharing = await agreeToPauseSharing();
  if (sharing === 'no') throw new Error('No images were made: the chat shared with your network keeps running.');
  if (sharing === 'yes') agreedAt = Date.now();
  const genId = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const off = onCoreEvent((e) => {
    if (e.type === 'builtin-image' && e.genId === genId) o.onStep?.(e.step, e.total, e.preview);
    // 0.31: a guide model is downloaded the first time it is used.
    if (e.type === 'image-tool' && e.genId === genId && e.total) {
      const what = isImageTool(String(e.id)) ? IMAGE_TOOLS[e.id as keyof typeof IMAGE_TOOLS].purpose : 'a helper model';
      o.onNote?.(`Downloading ${what} (once): ${Math.round((e.done / e.total) * 100)}%`);
    }
  });
  const onAbort = () => void rpc('image_cancel', { genId }).catch(() => undefined);
  o.signal.addEventListener('abort', onAbort, { once: true });
  try {
    // References go to the core with the request; it saves them in the generation's folder as
    // "Reference 1", "Reference 2", … next to "Output 1", "Output 2", ….
    const refs = await Promise.all([...(i.reference ? [i.reference] : []), ...(i.references ?? [])].slice(0, 8)
      .map(asRef));
    const r = await rpc<{ images: SavedMedia[]; seed: number; sec: number; dir: string }>('image_builtin', {
      genId, profile, prompt: i.prompt, negative: i.negative, width: i.width, height: i.height, seed: i.seed ?? null, count: i.count ?? 1,
      steps: i.steps, cfg: i.cfg, sampler: i.sampler, scheduler: i.scheduler, loras: i.loras ?? [], refs, strength: i.strength, dir: i.dir,
      start: i.start ? await asRef(i.start) : undefined, mask: i.mask ? await asRef(i.mask) : undefined, seamless: i.seamless === true,
      guide: i.guide ? { kind: i.guide.kind, image: await asRef(i.guide.image), strength: i.guide.strength, file: i.guide.file } : undefined,
      // The core pauses the chat shared with the network only when the person said yes above.
      pauseShare: sharing === 'yes',
    });
    const items = await Promise.all(r.images.map(async (m) => { const blob = await loadMedia(m.path); return { blob, url: URL.createObjectURL(blob), file: m.path }; }));
    return { items, seed: r.seed, promptId: genId, generationTimeSec: r.sec, dir: r.dir };
  } catch (e) {
    if (o.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    throw e;
  } finally {
    off();
    o.signal.removeEventListener('abort', onAbort);
    if (sharing === 'yes') agreedAt = Date.now();
  }
}

/**
 * Makes a picture 4× bigger with Real-ESRGAN in Lotus's engine (0.30). The upscaler model (18 or
 * 64 MB) is downloaded the first time; `onNote` tells how far that download is.
 */
export async function builtinUpscale(src: Blob | string, model: 'photo' | 'drawing', o: { signal: AbortSignal; dir?: string; name?: string; onNote?: (text: string) => void; onStep?: (step: number, total: number) => void }): Promise<{ blob: Blob; url: string; file: string; dir: string; sec: number }> {
  const genId = `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const off = onCoreEvent((e) => {
    if (e.type === 'image-tool' && e.genId === genId && e.total) o.onNote?.(`Downloading the AI upscaler (once): ${Math.round((e.done / e.total) * 100)}%`);
    if (e.type === 'builtin-image' && e.genId === genId) o.onStep?.(e.step, e.total);
  });
  const onAbort = () => void rpc('image_cancel', { genId }).catch(() => undefined);
  o.signal.addEventListener('abort', onAbort, { once: true });
  try {
    const r = await rpc<{ image: SavedMedia; dir: string; sec: number }>('image_upscale', {
      genId, model, dir: o.dir, name: o.name, ...(typeof src === 'string' ? { path: src } : { data: await fileToBase64(src) }),
    });
    const blob = await loadMedia(r.image.path);
    return { blob, url: URL.createObjectURL(blob), file: r.image.path, dir: r.dir, sec: r.sec };
  } catch (e) {
    if (o.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    throw e;
  } finally {
    off();
    o.signal.removeEventListener('abort', onAbort);
  }
}
