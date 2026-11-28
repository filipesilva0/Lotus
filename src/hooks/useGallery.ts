import { useCallback, useEffect, useRef, useState } from 'react';
import { GeneratedImage } from '../types/lotus';
import { comfy, ComfyBatch, dimensionsFor, LoraUse, TxtToImageInput } from '../services/comfyService';
import { idbGet, idbGetLocal, idbSet } from '../lib/idb';
import { deleteMedia, loadMedia, rpc, saveMedia } from '../lib/core';
import { builtinsNow } from '../lib/builtins';
import { axisLabel, extendPlan, GRID_AXES, gridLimit, gridPlan, hiresPlan, loopbackPlan, maxMegapixels, noSides, slowNote, upscalePlan, type GridAxis, type Sides } from '../images/edit';
import { composeGrid, extendCanvas, resizeBlob } from '../images/canvas';
import { removeBackground } from '../images/removeBg';
import { kv, storeMode } from '../lib/store';
import { reportActivity } from '../lib/bus';
import { uid } from '../lib/persist';
import { builtinGenerate, builtinUpscale } from '../services/builtinImages';
import { settingsFor, sizeFor, type ImageProfile } from '../models/imageProfiles';

export interface GenSession {
  id: string; title: string; ts: number; pinned?: boolean; folderId?: string;
  versions: GeneratedImage[]; index: number;
  /** This generation's folder under Lotus Studio/Images (0.9.5): Reference N and Output N files. */
  dir?: string;
}

export interface ImageParams {
  checkpoint: string; aspect: string; count: number; negative: string; cfg: number; steps: number;
  sampler: string; scheduler: string; seed: number | null; denoise: number;
  /** LoRAs to apply (optional; saved settings from older versions have none). */
  loras?: LoraUse[];
  /** Built-in engine (session 17): the image setup to use (models/imageProfiles.ts). */
  profile?: string;
  /** Resolution next to the aspect ratio (0.9.6): side of a square of the same area; 0 or missing = the model's own. */
  resolution?: number;
  /** 0.30 Hires fix: make it at the model's size, enlarge by `hiresScale`, redraw at `hiresStrength`. */
  hires?: boolean; hiresScale?: number; hiresStrength?: number;
  /** 0.30: patterns and textures that repeat with no seams (Lotus's engine). */
  seamless?: boolean;
}

/** One pass's pictures; each can carry its own details (a round's strength, a grid cell's settings). */
export type PassResult = Omit<ComfyBatch, 'items' | 'promptId'> & { promptId?: string; items: { blob: Blob; url: string; file?: string; meta?: Partial<GeneratedImage> }[]; dir?: string };
interface PassOpts {
  reference?: Blob | string; references?: Blob[]; strength?: number; width?: number; height?: number;
  /** undefined: the seed in the parameters; null: a new random one. */
  seed?: number | null; count?: number;
  start?: Blob | string; mask?: Blob; seamless?: boolean; dir?: string;
}
const axisName = (a: GridAxis) => GRID_AXES.find((x) => x.id === a)!.label;
const imageSize = async (b: Blob): Promise<[number, number]> => { const bmp = await createImageBitmap(b); const r: [number, number] = [bmp.width, bmp.height]; bmp.close(); return r; };

export const DEFAULT_PARAMS: ImageParams = {
  checkpoint: '', aspect: '1:1', count: 1, negative: 'lowres, blurry, distorted, text, watermark',
  cfg: 7, steps: 28, sampler: 'euler', scheduler: 'normal', seed: null, denoise: 0.65, loras: [],
};

/** Browser-only builds (and Lotus before session 14): sessions with image blobs in IndexedDB. */
const KEY = 'gallery.v1';
/** With the core: sessions in lotus.db, each image a file in Lotus Studio/Images (`file`). */
const CORE_KEY = 'lotus.gallery.v2';

type Saved = Omit<GenSession, 'versions'> & { versions: Omit<GeneratedImage, 'url' | 'blob'>[] };
const toSaved = (list: GenSession[]): Saved[] =>
  list.filter((s) => s.versions.some((v) => v.file)).map((s) => ({ ...s, versions: s.versions.filter((v) => v.file).map(({ url: _u, blob: _b, ...v }) => v) }));

/** Number of saved images (Usage page). */
export async function countSavedImages(): Promise<number> {
  const list = storeMode() === 'core' ? kv.getJson<Saved[]>(CORE_KEY, []) : ((await idbGet<GenSession[]>(KEY)) ?? []);
  return Array.isArray(list) ? list.reduce((a, s) => a + (s.versions?.length ?? 0), 0) : 0;
}

/** Fetches saved image files back into blobs, a few at a time. Missing files are dropped. */
async function loadFiles(list: Saved[]): Promise<GenSession[]> {
  const jobs = list.flatMap((s) => s.versions.map((v) => v));
  const blobs = new Map<string, Blob>();
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < jobs.length) {
      const v = jobs[next++];
      try { blobs.set(v.id, await loadMedia(v.file!)); } catch { /* moved or deleted outside Lotus */ }
    }
  }));
  return list.map((s) => {
    const versions = s.versions.filter((v) => blobs.has(v.id)).map((v) => { const blob = blobs.get(v.id)!; return { ...v, blob, url: URL.createObjectURL(blob) }; });
    return { ...s, versions, index: Math.min(s.index, Math.max(0, versions.length - 1)) };
  }).filter((s) => s.versions.length);
}

const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const blank = (): GenSession => ({ id: uid('gen'), title: 'New generation', ts: Date.now(), versions: [], index: 0 });

export type Gallery = ReturnType<typeof useGallery>;

export function useGallery(comfyUp: boolean | null, engine: 'builtin' | 'comfyui' = 'comfyui', profiles: ImageProfile[] = []) {
  const [sessions, setSessions] = useState<GenSession[]>([blank()]);
  const [activeId, setActiveId] = useState<string>(sessions[0].id);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The generation (sidebar row) the running job belongs to; its result lands there wherever you are. */
  const [busyId, setBusyId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [elapsed, setElapsed] = useState(0);
  /** Sampling progress, when the engine reports it (Lotus's own engine does; ComfyUI over HTTP doesn't). */
  const [step, setStep] = useState<{ step: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<{ width: number; height: number; checkpoint: string; steps: number; sampler: string } | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  const ref = useRef(sessions); ref.current = sessions;
  const activeRef = useRef(activeId); activeRef.current = activeId;

  // Load the saved gallery once. With the core the images are files in the Lotus Studio folder;
  // a gallery saved by an older Lotus (blobs in IndexedDB) is read once and then saved as files.
  const core = storeMode() === 'core';
  // Each generation's own folder under Images/, made once when it first saves something (0.9.5).
  const dirs = useRef(new Map<string, Promise<string>>());
  const dirFor = (sid: string, name: string): Promise<string> => {
    const known = ref.current.find((x) => x.id === sid)?.dir;
    if (known) return Promise.resolve(known);
    let p = dirs.current.get(sid);
    if (!p) {
      p = rpc<{ dir: string }>('media_folder', { name }).then((r) => { setSessions((l) => l.map((x) => (x.id === sid ? { ...x, dir: r.dir } : x))); return r.dir; });
      p.catch(() => dirs.current.delete(sid));
      dirs.current.set(sid, p);
    }
    return p;
  };
  useEffect(() => {
    const show = (list: GenSession[]) => {
      if (list.length) { const fresh = blank(); setSessions([fresh, ...list]); setActiveId(fresh.id); }
      setLoaded(true);
    };
    const fromBlobs = (saved: GenSession[] | undefined) =>
      (saved ?? []).map((s) => ({ ...s, versions: s.versions.map((v) => ({ ...v, url: v.blob ? URL.createObjectURL(v.blob) : '' })).filter((v) => v.url) })).filter((s) => s.versions.length);
    if (!core) { void idbGet<GenSession[]>(KEY).then((saved) => show(fromBlobs(saved))); return; }
    const saved = kv.getJson<Saved[] | null>(CORE_KEY, null);
    if (saved) void loadFiles(saved).then(show);
    else void idbGetLocal<GenSession[]>(KEY).then((legacy) => show(fromBlobs(legacy)));
  }, [core]);

  // Images the agent made from a chat (core tool image.generate) arrive as a change to the saved list.
  // They are kept in `external` until their files are loaded, so a save meanwhile doesn't drop them.
  const external = useRef<Saved[]>([]);
  useEffect(() => {
    if (!core) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== CORE_KEY || !e.newValue) return;
      let list: Saved[] = [];
      try { list = JSON.parse(e.newValue) as Saved[]; } catch { return; }
      const known = new Set([...ref.current.map((x) => x.id), ...external.current.map((x) => x.id)]);
      const fresh = list.filter((x) => !known.has(x.id));
      if (!fresh.length) return;
      external.current = [...fresh, ...external.current];
      void loadFiles(fresh).then((loadedList) => {
        external.current = external.current.filter((x) => !fresh.some((f) => f.id === x.id));
        if (!loadedList.length) return;
        setSessions((p) => {
          const blankFirst = p[0] && !p[0].versions.length ? [p[0]] : [];
          return [...blankFirst, ...loadedList, ...p.slice(blankFirst.length)];
        });
      });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [core]);

  // Save. With the core, new images are written to disk first (once each), then the list.
  const [saveError, setSaveError] = useState<string | null>(null);
  const uploading = useRef(new Set<string>());
  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => {
      if (!core) {
        void idbSet(KEY, sessions.filter((s) => s.versions.length).map((s) => ({ ...s, versions: s.versions.map((v) => ({ ...v, url: '' })) })));
        return;
      }
      const unsaved = sessions.flatMap((s) => s.versions.filter((v) => v.blob && !v.file && !uploading.current.has(v.id)).map((v) => ({ s, v })));
      kv.setJson(CORE_KEY, [...external.current, ...toSaved(sessions)]);
      if (!unsaved.length) return;
      unsaved.forEach(({ v }) => uploading.current.add(v.id));
      void (async () => {
        const files = new Map<string, string>();
        for (const { s, v } of unsaved) {
          try {
            const dir = await dirFor(s.id, v.prompt || s.title || 'image');
            files.set(v.id, (await saveMedia(v.blob!, 'Output', { dir, numbered: true })).path);
          }
          catch (e) { setSaveError(`An image could not be saved to the Lotus Studio folder: ${(e as Error).message}`); }
          finally { uploading.current.delete(v.id); }
        }
        if (files.size) {
          setSaveError(null);
          // Updating state saves the list on the next pass.
          setSessions((p) => p.map((s) => ({ ...s, versions: s.versions.map((v) => (files.has(v.id) ? { ...v, file: files.get(v.id) } : v)) })));
        }
      })();
    }, 800);
    return () => clearTimeout(t);
  }, [sessions, loaded, core]);

  useEffect(() => {
    if (!busy) { setElapsed(0); return; }
    const t0 = Date.now();
    const t = setInterval(() => setElapsed((Date.now() - t0) / 1000), 250);
    return () => clearInterval(t);
  }, [busy]);

  const active = sessions.find((s) => s.id === activeId) ?? sessions[0];
  const current: GeneratedImage | undefined = active.versions[active.index];

  const patch = useCallback((id: string, fn: (s: GenSession) => GenSession) => setSessions((p) => p.map((s) => (s.id === id ? fn(s) : s))), []);
  const newSession = useCallback(() => {
    const existing = ref.current.find((s) => !s.versions.length);
    if (existing) { setActiveId(existing.id); return; }
    const s = blank(); setSessions((p) => [s, ...p]); setActiveId(s.id);
  }, []);
  const remove = useCallback((id: string) => {
    const rest = ref.current.filter((s) => s.id !== id);
    if (!rest.length) { const s = blank(); setSessions([s]); setActiveId(s.id); return; }
    setSessions(rest); if (activeRef.current === id) setActiveId(rest[0].id);
  }, []);
  const removeVersion = useCallback((id: string, vid: string) => patch(id, (s) => { const versions = s.versions.filter((v) => v.id !== vid); return { ...s, versions, index: Math.min(s.index, Math.max(0, versions.length - 1)) }; }), [patch]);

  /** Runs one ComfyUI job and files the results into the active session as new versions. */
  const run = useCallback(async (what: GeneratedImage['kind'], title: string, meta: Omit<GeneratedImage, 'id' | 'url' | 'blob' | 'seed' | 'generationTimeSec' | 'timestamp' | 'kind'>, job: (onTick: (ms: number, q: boolean) => void, signal: AbortSignal, onStep: (step: number, total: number) => void, note: (text: string) => void) => Promise<PassResult>) => {
    const sid = activeRef.current;
    const c = new AbortController(); ctrl.current = c;
    setBusy(true); setBusyId(sid); setError(null); setLabel(title); setStep(null);
    const id = uid('img');
    reportActivity({ id, kind: 'image', label: 'Image' });
    try {
      const r = await job((ms, q) => reportActivity({ id, kind: 'image', label: q ? 'Queued' : `${Math.floor(ms / 1000)}s` }), c.signal,
        (step, total) => {
          // sd-cli also draws bars while it loads the model (hundreds of tensors); only sampling steps count.
          if (total > 200) return;
          setStep({ step, total }); reportActivity({ id, kind: 'image', label: `${step}/${total}`, progress: step / total }); },
        (text) => { setLabel(text); setStep(null); });
      // Images from the built-in engine are already files in Lotus Studio/Images (`file`), so they are not saved twice.
      const made: GeneratedImage[] = r.items.map((it, k) => ({ ...meta, id: `${id}-${k}`, url: it.url, blob: it.blob, file: it.file, seed: r.seed, generationTimeSec: r.generationTimeSec, timestamp: stamp(), kind: what, ...it.meta }));
      patch(sid, (s) => ({
        ...s, ts: Date.now(), title: s.versions.length ? s.title : meta.prompt.slice(0, 40) || 'Untitled', dir: r.dir ?? s.dir,
        versions: [...s.versions, ...made], index: s.versions.length,
      }));
      // If that row was a blank "New generation" that got hidden meanwhile, make sure it is still listed.
      setSessions((p) => (p.some((s) => s.id === sid) ? p : [{ ...blank(), id: sid, title: meta.prompt.slice(0, 40) || 'Untitled', versions: made, index: 0 }, ...p]));
      reportActivity({ id, kind: 'image', label: 'Image ready', done: true });
    } catch (e) {
      if (!c.signal.aborted) setError((e as Error).message);
      reportActivity({ id, kind: 'image', label: 'Image', done: true });
    } finally { setBusy(false); setBusyId(null); setStep(null); ctrl.current = null; }
  }, [patch]);

  const input = (prompt: string, p: ImageParams, o: { width?: number; height?: number } = {}): TxtToImageInput => {
    const d = dimensionsFor(p.aspect, p.checkpoint, p.resolution);
    const width = o.width ?? d.width, height = o.height ?? d.height;
    setInfo({ width, height, checkpoint: p.checkpoint, steps: p.steps, sampler: p.sampler });
    return { prompt, negativePrompt: p.negative, checkpoint: p.checkpoint, steps: p.steps, cfg: p.cfg, width, height, seed: p.seed ?? undefined, sampler: p.sampler, scheduler: p.scheduler, count: p.count, loras: p.loras?.filter((l) => l.name) };
  };
  const metaOf = (prompt: string, p: ImageParams, w: number, h: number) => ({ prompt, negativePrompt: p.negative, steps: p.steps, cfg: p.cfg, dimensions: `${w}×${h}`, checkpoint: p.checkpoint, sampler: p.sampler, loras: p.loras?.length ? p.loras.filter((l) => l.name) : undefined });

  /** The image setup a run uses with the built-in engine (the picked one, else the first complete one). */
  const profileFor = (p: ImageParams) => profiles.find((x) => x.id === p.profile) ?? profiles[0];
  const noProfile = () => { setError('No image model is ready. Get one in Settings → Models, or finish its setup there.'); return Promise.resolve(); };
  /** The steps, guidance and size a run really uses (some models lock their sampling). */
  const runSettings = (p: ImageParams, o: { width?: number; height?: number } = {}) => {
    const prof = engine === 'builtin' ? profileFor(p) : undefined;
    if (!prof) {
      const d = dimensionsFor(p.aspect, p.checkpoint, p.resolution);
      return { prof, width: o.width ?? d.width, height: o.height ?? d.height, steps: p.steps, cfg: p.cfg, sampler: p.sampler, model: p.checkpoint };
    }
    const st = settingsFor(prof);
    const size = o.width && o.height ? { width: o.width, height: o.height } : sizeFor(p.aspect, prof, p.resolution);
    return { prof, ...size, steps: st.locked ? st.steps : p.steps, cfg: st.locked ? st.cfg : p.cfg, sampler: st.locked ? st.sampler : p.sampler, model: prof.name };
  };
  const metaFor = (prompt: string, p: ImageParams, r: ReturnType<typeof runSettings>, extra: Partial<GeneratedImage> = {}) => ({
    prompt, negativePrompt: p.negative, steps: r.steps, cfg: r.cfg, dimensions: `${r.width}×${r.height}`, checkpoint: r.model, profile: r.prof?.id, sampler: r.sampler,
    loras: p.loras?.length ? p.loras.filter((l) => l.name) : undefined, ...extra,
  });

  /**
   * One pass of either engine (0.30), so the tools that chain passes (sharper big images, rounds,
   * grids) work the same on Lotus's engine and on ComfyUI. `dir` keeps every pass of one job in the
   * same generation folder.
   */
  const pass = async (prompt: string, p: ImageParams, o: PassOpts, signal: AbortSignal, onStep: (step: number, total: number) => void): Promise<PassResult> => {
    const r = runSettings(p, o);
    setInfo({ width: r.width, height: r.height, checkpoint: r.model, steps: r.steps, sampler: r.sampler });
    const seed = o.seed === undefined ? p.seed ?? undefined : o.seed ?? undefined;
    if (engine === 'builtin') {
      if (!r.prof) throw new Error('No image model is ready. Get one in Settings → Models, or finish its setup there.');
      return builtinGenerate(r.prof, {
        prompt, negative: p.negative, width: r.width, height: r.height, seed, count: o.count ?? p.count, steps: r.steps, cfg: r.cfg, sampler: p.sampler, scheduler: p.scheduler,
        loras: p.loras?.filter((l) => l.name), reference: o.reference, references: o.references, strength: o.strength, start: o.start, mask: o.mask, seamless: o.seamless,
        dir: o.dir ?? ref.current.find((x) => x.id === activeRef.current)?.dir,
      }, { signal, onStep });
    }
    if (o.seamless) throw new Error('Seamless patterns need Lotus’s own image engine. Switch Images to Lotus in Settings → Engines.');
    const inp: TxtToImageInput = { prompt, negativePrompt: p.negative, checkpoint: p.checkpoint, steps: p.steps, cfg: p.cfg, width: r.width, height: r.height, seed, sampler: p.sampler, scheduler: p.scheduler, count: o.count ?? p.count, loras: p.loras?.filter((l) => l.name) };
    const from = o.start ?? o.reference ?? o.references?.[0];
    if (!from) return comfy.txt2img({ ...inp, signal });
    const blob = typeof from === 'string' ? await loadMedia(from) : from;
    return comfy.img2img({ ...inp, signal }, blob, o.strength ?? p.denoise);
  };
  const dropFiles = (items: { file?: string }[]) => { if (core) for (const it of items) if (it.file) void deleteMedia(it.file).catch(() => undefined); };
  const sourceOf = (img: GeneratedImage): Blob | string => img.file ?? img.blob!;
  const sizeOf = (img: GeneratedImage) => { const [w, h] = img.dimensions.split('×').map(Number); return { w, h }; };
  const machine = () => builtinsNow().machine;

  /**
   * Makes images from the prompt. With reference images: FLUX.2 (built-in engine) uses all of them;
   * other models start from the first one (image to image). They are kept in the generation's folder.
   * 0.30: Hires fix (make it small, enlarge, redraw the details) and seamless patterns.
   */
  const generate = (prompt: string, p: ImageParams, references: Blob[] = []) => {
    const reference = references[0];
    if (engine === 'builtin' && !profileFor(p)) return noProfile();
    if (reference && core && engine !== 'builtin') {
      const sid = activeRef.current;
      void dirFor(sid, prompt).then((dir) => saveMedia(reference, 'Reference', { dir, numbered: true, reuse: true })).catch(() => undefined);
    }
    const r = runSettings(p);
    const seamless = !!p.seamless;
    if (p.hires && !reference) {
      const plan = hiresPlan(r.width, r.height, p.hiresScale ?? 2, machine());
      const strength = p.hiresStrength ?? 0.35;
      if (plan.scale <= 1) { setError('This computer doesn’t have the graphics memory for a bigger picture at this size. Turn off Hires fix, or pick a smaller resolution.'); return Promise.resolve(); }
      const big = runSettings(p, { width: plan.width, height: plan.height });
      return run('hires', 'Sharper big image', metaFor(prompt, p, big, { denoise: strength, seamless: seamless || undefined, note: `Hires fix ×${plan.scale}${plan.lowered ? ' (lowered to fit this computer)' : ''}` }), async (_t, signal, onStep, note) => {
        note('Making it at the model’s size');
        const first = await pass(prompt, p, { seamless }, signal, onStep);
        const out: PassResult = { items: [], seed: first.seed, generationTimeSec: first.generationTimeSec, dir: first.dir };
        for (let k = 0; k < first.items.length; k++) {
          note(first.items.length > 1 ? `Redrawing the details (${k + 1} of ${first.items.length})` : 'Redrawing the details at the bigger size');
          const enlarged = await resizeBlob(first.items[k].blob, plan.width, plan.height);
          const second = await pass(prompt, p, { start: enlarged, strength, width: plan.width, height: plan.height, seed: first.seed + k, count: 1, seamless, dir: first.dir }, signal, onStep);
          out.items.push(...second.items);
          out.generationTimeSec += second.generationTimeSec;
        }
        dropFiles(first.items);
        return out;
      });
    }
    return run(reference ? 'img2img' : 'txt2img', 'Generating', metaFor(prompt, p, r, { denoise: reference ? p.denoise : undefined, seamless: seamless || undefined }),
      (_t, signal, onStep) => pass(prompt, p, { references, reference: engine === 'builtin' ? undefined : reference, strength: reference ? p.denoise : undefined, seamless }, signal, onStep));
  };

  /** Same prompt, new seeds, nudged from the chosen image (img2img at moderate denoise). */
  const variation = (img: GeneratedImage, p: ImageParams) => {
    const { w, h } = sizeOf(img);
    const q: ImageParams = { ...p, seed: null, count: Math.min(p.count, 4), profile: img.profile ?? p.profile, checkpoint: engine === 'builtin' ? p.checkpoint : img.checkpoint };
    if (engine === 'builtin' && !profileFor(q)) return noProfile();
    const r = runSettings(q, { width: w, height: h });
    return run('variation', 'Making variations', metaFor(img.prompt, q, r, { denoise: 0.55 }), (_t, signal, onStep) => pass(img.prompt, q, { start: sourceOf(img), strength: 0.55, width: w, height: h, seed: null }, signal, onStep));
  };

  /** 0.30: start from this picture with a new prompt (or the same one) and a chosen strength. */
  const remix = (img: GeneratedImage, prompt: string, p: ImageParams, strength: number) => {
    const { w, h } = sizeOf(img);
    const q: ImageParams = { ...p, profile: img.profile ?? p.profile };
    if (engine === 'builtin' && !profileFor(q)) return noProfile();
    const r = runSettings(q, { width: w, height: h });
    return run('img2img', 'Remixing', metaFor(prompt, q, r, { denoise: strength, note: 'Remix of a picture' }), (_t, signal, onStep) => pass(prompt, q, { start: sourceOf(img), strength, width: w, height: h }, signal, onStep));
  };

  /**
   * Bigger pictures (0.30): an AI upscaler (Real-ESRGAN in Lotus's engine; it makes ×4, and ×2 is
   * that result made half as big again), or a plain smooth resize, which works everywhere.
   */
  const upscale = (img: GeneratedImage, factor: 2 | 4, how: 'photo' | 'drawing' | 'plain' = 'plain') => {
    const { w, h } = sizeOf(img);
    const plan = upscalePlan(w, h, factor);
    if (!plan.ok) { setError(plan.why); return Promise.resolve(); }
    const label = how === 'plain' ? `Plain ×${factor}` : `AI ×${factor} (${how === 'photo' ? 'photos' : 'drawings'})`;
    return run('upscale', `Upscaling ×${factor}`, { prompt: img.prompt, negativePrompt: img.negativePrompt, steps: img.steps, cfg: img.cfg, dimensions: `${plan.width}×${plan.height}`, checkpoint: img.checkpoint, profile: img.profile, note: label },
      async (_t, signal, onStep, note) => {
        const t0 = Date.now();
        if (how === 'plain') {
          const blob = await resizeBlob(img.blob!, plan.width, plan.height);
          return { items: [{ blob, url: URL.createObjectURL(blob) }], seed: img.seed, generationTimeSec: Math.round((Date.now() - t0) / 100) / 10 };
        }
        const slow = slowNote(machine(), 'the AI upscaler');
        note(slow ? 'AI upscaling on the processor' : 'AI upscaling');
        const dir = ref.current.find((x) => x.id === activeRef.current)?.dir;
        const r = await builtinUpscale(img.file ?? img.blob!, how, { signal, dir, name: img.prompt, onNote: note, onStep });
        if (factor === 4) return { items: [r], seed: img.seed, generationTimeSec: r.sec, dir: r.dir };
        const blob = await resizeBlob(r.blob, plan.width, plan.height);
        dropFiles([r]);
        return { items: [{ blob, url: URL.createObjectURL(blob) }], seed: img.seed, generationTimeSec: r.sec, dir: r.dir };
      });
  };

  /**
   * Paint over and replace part of a picture. Lotus's engine takes a black-and-white mask (white is
   * redrawn); ComfyUI reads the painted area from the picture's transparency.
   */
  const inpaint = (img: GeneratedImage, maskedPng: Blob, prompt: string, p: ImageParams, mask?: Blob, strength = 1) => {
    const { w, h } = sizeOf(img);
    if (engine === 'builtin') {
      const q: ImageParams = { ...p, count: 1, profile: img.profile ?? p.profile };
      if (!profileFor(q)) return noProfile();
      if (!mask) { setError('Paint the area to change first.'); return Promise.resolve(); }
      const r = runSettings(q, { width: w, height: h });
      return run('inpaint', 'Repainting', metaFor(prompt, q, r, { denoise: strength }), (_t, signal, onStep) => pass(prompt, q, { start: sourceOf(img), mask, strength, width: w, height: h, count: 1 }, signal, onStep));
    }
    const inp = input(prompt, { ...p, checkpoint: img.checkpoint, count: 1 }, { width: w, height: h });
    return run('inpaint', 'Inpainting', { ...metaOf(prompt, p, w, h), checkpoint: img.checkpoint }, (tick, signal) => comfy.inpaint({ ...inp, signal, onTick: tick }, maskedPng));
  };

  /** Extend the canvas outward by any share of each side (0.30; ComfyUI got a fixed 25% before). */
  const outpaint = (img: GeneratedImage, share: Sides, prompt: string, p: ImageParams) => {
    const { w, h } = sizeOf(img);
    if (noSides(share)) return Promise.resolve();
    const plan = extendPlan(w, h, share);
    const limit = maxMegapixels(machine());
    if (plan.width * plan.height > limit * 1.5e6) { setError(`${plan.width}×${plan.height} is more than this computer can draw at once (about ${limit} megapixels). Extend less, or extend in two steps and upscale at the end.`); return Promise.resolve(); }
    if (engine === 'builtin') {
      const q: ImageParams = { ...p, count: 1, profile: img.profile ?? p.profile };
      if (!profileFor(q)) return noProfile();
      const r = runSettings(q, { width: plan.width, height: plan.height });
      return run('outpaint', 'Extending the canvas', metaFor(prompt, q, r, { note: 'Canvas extended' }), async (_t, signal, onStep) => {
        const { image, mask } = await extendCanvas(img.blob!, plan.pad, plan.width, plan.height);
        return pass(prompt, q, { start: image, mask, strength: 1, width: plan.width, height: plan.height, count: 1 }, signal, onStep);
      });
    }
    const inp = input(prompt, { ...p, checkpoint: img.checkpoint, count: 1 }, { width: plan.width, height: plan.height });
    return run('outpaint', 'Extending canvas', { ...metaOf(prompt, p, plan.width, plan.height), checkpoint: img.checkpoint }, (tick, signal) => comfy.outpaint({ ...inp, signal, onTick: tick }, img.blob!, plan.pad));
  };

  /** 0.30: refine in rounds (loopback). Each round starts from the last result and changes a little more. */
  const loopback = (img: GeneratedImage, prompt: string, p: ImageParams, rounds: number, startStrength: number, grow: number) => {
    const { w, h } = sizeOf(img);
    const q: ImageParams = { ...p, count: 1, profile: img.profile ?? p.profile };
    if (engine === 'builtin' && !profileFor(q)) return noProfile();
    const plan = loopbackPlan(rounds, startStrength, grow);
    const r = runSettings(q, { width: w, height: h });
    return run('loopback', `Refining in ${plan.length} rounds`, metaFor(prompt, q, r), async (_t, signal, onStep, note) => {
      let from: Blob | string = sourceOf(img);
      const out: PassResult = { items: [], seed: img.seed, generationTimeSec: 0 };
      const baseSeed = q.seed ?? Math.floor(Math.random() * 2 ** 31);
      for (let i = 0; i < plan.length; i++) {
        note(`Round ${i + 1} of ${plan.length} (strength ${Math.round(plan[i] * 100)}%)`);
        const one = await pass(prompt, q, { start: from, strength: plan[i], width: w, height: h, seed: baseSeed + i, count: 1, dir: out.dir }, signal, onStep);
        out.dir ??= one.dir; out.seed = one.seed; out.generationTimeSec += one.generationTimeSec;
        out.items.push(...one.items.map((it) => ({ ...it, meta: { denoise: plan[i], seed: one.seed, note: `Round ${i + 1} of ${plan.length}` } })));
        from = one.items[0].file ?? one.items[0].blob;
      }
      return out;
    });
  };

  /**
   * 0.30: compare two settings in a labelled grid. Every picture uses the same seed, so only the
   * settings differ. The grid comes first, then each picture on its own.
   */
  const grid = (prompt: string, p: ImageParams, xAxis: GridAxis, xs: (number | string)[], yAxis: GridAxis | null, ys: (number | string)[], reference?: Blob) => {
    const plan = gridPlan(xAxis, xs, yAxis, ys, gridLimit(machine()));
    if ('error' in plan) { setError(plan.error); return Promise.resolve(); }
    if (!reference && (xAxis === 'denoise' || yAxis === 'denoise')) { setError('Start-picture strength only changes something when a start picture is attached. Add one with + in the prompt box, or pick another setting.'); return Promise.resolve(); }
    if (engine === 'builtin' && !profileFor(p)) return noProfile();
    const r = runSettings(p);
    const seed = p.seed ?? Math.floor(Math.random() * 2 ** 31);
    const title = `${axisName(xAxis)}${yAxis ? ` × ${axisName(yAxis)}` : ''}`;
    return run('grid', `Grid: ${title}`, metaFor(prompt, p, r, { note: `Grid: ${title}` }), async (_t, signal, onStep, note) => {
      const cells: (PassResult['items'][number] & { meta?: Partial<GeneratedImage> })[] = [];
      const out: PassResult = { items: [], seed, generationTimeSec: 0 };
      for (let i = 0; i < plan.cells.length; i++) {
        const c = plan.cells[i];
        note(`Picture ${i + 1} of ${plan.cells.length}`);
        const q: ImageParams = { ...p, ...(c.patch as Partial<ImageParams>), count: 1 };
        const one = await pass(prompt, q, { seed: c.patch.seed !== undefined ? Number(c.patch.seed) : seed, count: 1, reference, strength: reference ? q.denoise : undefined, dir: out.dir }, signal, onStep);
        out.dir ??= one.dir; out.generationTimeSec += one.generationTimeSec;
        const label = Object.entries(c.patch).map(([k, v]) => axisLabel(k as GridAxis, v!)).join(' · ');
        cells.push({ ...one.items[0], meta: { kind: 'txt2img', seed: one.seed, steps: q.steps, cfg: q.cfg, sampler: q.sampler, note: label } });
      }
      note('Putting the grid together');
      const cols = xs.length;
      const rows = Array.from({ length: Math.ceil(cells.length / cols) }, (_, y) => cells.slice(y * cols, y * cols + cols).map((c) => c.blob));
      const gridBlob = await composeGrid(rows, xs.map((v) => axisLabel(xAxis, v)), yAxis ? ys.map((v) => axisLabel(yAxis, v)) : []);
      const [gw, gh] = await imageSize(gridBlob);
      out.items = [{ blob: gridBlob, url: URL.createObjectURL(gridBlob), meta: { dimensions: `${gw}×${gh}` } }, ...cells];
      return out;
    });
  };

  /** 0.30: one click, the background made see-through (BiRefNet, run inside the app). */
  const removeBg = (img: GeneratedImage) => run('nobg', 'Removing the background', { prompt: img.prompt, negativePrompt: img.negativePrompt, steps: img.steps, cfg: img.cfg, dimensions: img.dimensions, checkpoint: img.checkpoint, profile: img.profile, note: 'Background removed' },
    async (_t, signal, _s, note) => {
      const t0 = Date.now();
      const blob = img.blob ?? await loadMedia(img.file!);
      const r = await removeBackground(blob, { signal, onNote: note });
      return { items: [{ blob: r.blob, url: URL.createObjectURL(r.blob) }], seed: img.seed, generationTimeSec: Math.round((Date.now() - t0) / 100) / 10 };
    });

  /** 0.30: star or unstar a picture for the gallery. */
  const toggleFavourite = (sid: string, vid: string) => patch(sid, (s) => ({ ...s, versions: s.versions.map((v) => (v.id === vid ? { ...v, favourite: !v.favourite } : v)) }));

  const cancel = useCallback(() => ctrl.current?.abort(), []);
  const stepVersion = (d: -1 | 1) => patch(active.id, (s) => ({ ...s, index: Math.min(s.versions.length - 1, Math.max(0, s.index + d)) }));
  const selectVersion = (i: number) => patch(active.id, (s) => ({ ...s, index: i }));

  return { sessions, active, activeId: active.id, setActiveId, current, busy, busyId, label, elapsed, step, error: error ?? saveError, info, comfyUp, engine,
    newSession, remove, removeVersion, patch, generate, variation, remix, upscale, inpaint, outpaint, loopback, grid, removeBg, toggleFavourite, cancel, stepVersion, selectVersion, setError };
}
