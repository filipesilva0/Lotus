// 0.30.0 Images on the built-in engine: extending the canvas by any amount, sharper big images,
// refining in rounds, settings grids and the gallery's search (plain arithmetic in src/images/edit.ts),
// sized for every kind of computer; and Lotus's engine painting over part of a picture, making
// seamless patterns and upscaling with Real-ESRGAN (with a stand-in sd-cli).

import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  axisLabel, extendPlan, filterGallery, galleryItems, galleryModels, gridLimit, gridPlan, hiresPlan, loopbackPlan, maxMegapixels,
  noSides, parseAxis, slowNote, upscalePlan, type PcFacts,
} from '../../src/images/edit';
import { IMAGE_TOOLS, IMAGE_TOOL_IDS, imageToolPath } from '../../src/images/tools';
import { sdcppArgs, sdcppHasMask, sdcppHasUpscale, sdcppSeamless, type ImageProfile } from '../../src/models/imageProfiles';
import { licenceUse } from '../../src/models/library';
import type { GeneratedImage } from '../../src/types/lotus';
import { Builtins } from '../src/engines/manager';
import { builtinRpc } from '../src/engines/rpc';
import { openDb } from '../src/db';

const dirs: string[] = [];
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v030-${tag}-`)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } } });

const NO_GPU: PcFacts = { gpu: 'none', vramGb: 0, unified: false };
const GPU6: PcFacts = { gpu: 'nvidia', vramGb: 6, unified: false };
const GPU8: PcFacts = { gpu: 'nvidia', vramGb: 8, unified: false };
const GPU16: PcFacts = { gpu: 'nvidia', vramGb: 16, unified: false };
const GPU24: PcFacts = { gpu: 'nvidia', vramGb: 24, unified: false };
const MAC16: PcFacts = { gpu: 'apple', vramGb: 16, unified: true };

describe('sized for every computer', () => {
  test('bigger cards draw bigger pictures and bigger grids', () => {
    expect([NO_GPU, GPU6, GPU8, GPU16, GPU24].map(maxMegapixels)).toEqual([1, 1.5, 2.5, 4, 6]);
    expect([NO_GPU, GPU6, GPU8, GPU16, GPU24].map(gridLimit)).toEqual([4, 6, 9, 16, 16]);
    // A Mac shares its memory with everything else: 16 GB counts like an 8 GB card.
    expect(maxMegapixels(MAC16)).toBe(2.5);
    expect(maxMegapixels(null)).toBe(1);
  });
  test('a computer without a graphics card is warned before slow work', () => {
    expect(slowNote(NO_GPU, 'the AI upscaler')).toMatch(/no graphics card.*several minutes/);
    expect(slowNote(GPU8, 'the AI upscaler')).toBeNull();
  });
});

describe('extending the canvas', () => {
  test('any amount on any side, rounded to what the models need', () => {
    const p = extendPlan(1024, 1024, { left: 0.25, top: 0, right: 0.25, bottom: 0 });
    expect(p).toEqual({ pad: { left: 256, top: 0, right: 256, bottom: 0 }, width: 1536, height: 1024 });
    // 30% of 1000 is 300 → 1300, rounded up to 1344; the extra goes to the side that grows.
    const q = extendPlan(1000, 768, { left: 0, top: 0, right: 0.3, bottom: 0.1 });
    expect(q.width % 64).toBe(0); expect(q.height % 64).toBe(0);
    expect(q.pad.left).toBe(0); expect(q.pad.top).toBe(0);
    expect(q.width).toBe(1344); expect(q.pad.right).toBe(344);
    // More than double one side is capped; nonsense is ignored.
    expect(extendPlan(512, 512, { left: 9, top: Number.NaN, right: -1, bottom: 0 }).pad).toEqual({ left: 1024, top: 0, right: 0, bottom: 0 });
    expect(noSides({ left: 0, top: 0, right: 0, bottom: 0 })).toBe(true);
  });
});

describe('sharper big images (Hires fix)', () => {
  test('the scale is lowered until it fits the computer', () => {
    expect(hiresPlan(1024, 1024, 2, GPU24)).toEqual({ width: 2048, height: 2048, scale: 2, lowered: false });
    const mid = hiresPlan(1024, 1024, 2, GPU8);
    expect(mid.lowered).toBe(true);
    expect(mid.width * mid.height).toBeLessThanOrEqual(2.5e6);
    expect(mid.width % 64).toBe(0);
    // SD 1.5 at 512 on a processor-only PC: ×2 is 1 megapixel, which still fits.
    expect(hiresPlan(512, 512, 2, NO_GPU)).toMatchObject({ width: 1024, height: 1024, lowered: false });
    // Already at the limit: no room to enlarge at all.
    expect(hiresPlan(1024, 1024, 2, NO_GPU).scale).toBe(1);
  });
});

describe('refining in rounds and upscaling', () => {
  test('each round changes a little more, never everything', () => {
    expect(loopbackPlan(4, 0.3, 0.05)).toEqual([0.3, 0.35, 0.4, 0.45]);
    expect(loopbackPlan(3, 0.9, 0.1)).toEqual([0.9, 0.95, 0.95]);
    expect(loopbackPlan(40, 0.3, 0).length).toBe(12);
  });
  test('upscaling refuses sizes too big to save', () => {
    expect(upscalePlan(1024, 768, 4)).toEqual({ ok: true, width: 4096, height: 3072 });
    expect(upscalePlan(6000, 6000, 4)).toMatchObject({ ok: false });
  });
});

describe('compare settings in a grid', () => {
  test('values are read and checked', () => {
    expect(parseAxis('steps', '10, 20, 30')).toEqual({ values: [10, 20, 30] });
    expect(parseAxis('cfg', '3.5; 7')).toEqual({ values: [3.5, 7] });
    expect(parseAxis('denoise', '30%, 0.5')).toEqual({ values: [0.3, 0.5] });
    expect(parseAxis('sampler', 'euler, euler, dpmpp_2m')).toEqual({ values: ['euler', 'dpmpp_2m'] });
    expect(parseAxis('steps', '10, 2.5')).toMatchObject({ error: expect.stringMatching(/whole number/) });
    expect(parseAxis('steps', '')).toMatchObject({ error: expect.stringMatching(/Type some values/) });
  });
  test('every combination, within what the computer can make', () => {
    const g = gridPlan('steps', [10, 20], 'cfg', [3, 5, 7], 9);
    expect('cells' in g && g.cells.length).toBe(6);
    expect('cells' in g && g.cells[3]).toEqual({ x: 1, y: 1, patch: { steps: 20, cfg: 5 } });
    expect(gridPlan('steps', [1, 2, 3], 'cfg', [1, 2], 4)).toMatchObject({ error: expect.stringMatching(/6 pictures.*up to 4/) });
    expect(gridPlan('steps', [1], 'steps', [2], 9)).toMatchObject({ error: expect.stringMatching(/two different/) });
    expect(gridPlan('seed', [1, 2, 3], null, [], 4)).toMatchObject({ cells: [{ patch: { seed: 1 } }, { patch: { seed: 2 } }, { patch: { seed: 3 } }] });
    expect(axisLabel('denoise', 0.45)).toBe('Strength 45%');
    expect(axisLabel('cfg', 5)).toBe('Guidance 5');
  });
});

describe('the gallery', () => {
  const img = (id: string, prompt: string, checkpoint: string, favourite?: boolean): GeneratedImage =>
    ({ id, url: '', prompt, checkpoint, favourite, seed: 1, steps: 1, cfg: 1, dimensions: '1×1', generationTimeSec: 1, timestamp: '' });
  const sessions = [
    { id: 's1', versions: [img('a', 'A red fox in snow', 'SDXL'), img('b', 'A red fox, close up', 'SDXL', true)] },
    { id: 's2', versions: [img('c', 'Blue ocean waves', 'FLUX.2 Klein')] },
  ];
  const all = galleryItems(sessions);
  test('search by prompt, filter by model and favourites', () => {
    expect(all.map((x) => `${x.sessionId}:${x.index}`)).toEqual(['s1:0', 's1:1', 's2:0']);
    expect(filterGallery(all, { q: 'fox red' }).map((x) => x.image.id)).toEqual(['a', 'b']);
    expect(filterGallery(all, { q: 'fox', favourites: true }).map((x) => x.image.id)).toEqual(['b']);
    expect(filterGallery(all, { model: 'FLUX.2 Klein' }).map((x) => x.image.id)).toEqual(['c']);
    expect(galleryModels(all)).toEqual([{ model: 'SDXL', count: 2 }, { model: 'FLUX.2 Klein', count: 1 }]);
  });
});

describe('helper models allow selling', () => {
  test('Real-ESRGAN and BiRefNet only (no BRIA background remover)', () => {
    // 0.31: the SD 1.5 guide models are CreativeML OpenRAIL-M like SD 1.5 itself (selling allowed, with use limits).
    for (const id of IMAGE_TOOL_IDS) expect(licenceUse(IMAGE_TOOLS[id].licence)).toBe(id.startsWith('cn-sd15') ? 'limits' : 'open');
    expect(JSON.stringify(IMAGE_TOOLS)).not.toMatch(/bria|rmbg/i);
    expect(imageToolPath(IMAGE_TOOLS['esrgan-photo'])).toBe('image/upscale_models/RealESRGAN_x4plus.pth');
  });
});

describe('sd-cli switches', () => {
  const p: ImageProfile = { id: 'p', name: 'SD 1.5', family: 'sd15', files: { model: 'm.safetensors', vae: 'v.safetensors' } };
  const base = { prompt: 'x', width: 512, height: 512, seed: 1, count: 1, steps: 4, cfg: 7, sampler: 'euler', scheduler: 'normal', output: '/o.png' };
  test('the build’s own names for seamless patterns, mask and upscale mode', () => {
    expect(sdcppSeamless('  --circular  enable circular padding')).toEqual(['--circular']);
    expect(sdcppSeamless('  --circularx\n  --circulary')).toEqual(['--circularx', '--circulary']);
    expect(sdcppSeamless('  --circular-x\n  --circular-y')).toEqual(['--circular-x', '--circular-y']);
    expect(sdcppSeamless('  --steps')).toEqual([]);
    expect(sdcppHasMask('  --mask <path>')).toBe(true);
    expect(sdcppHasUpscale('-M, --mode [img_gen, upscale]\n --upscale-model')).toBe(true);
    expect(sdcppHasUpscale('-M, --mode [img_gen]')).toBe(false);
  });
  test('a mask only goes with a start picture', () => {
    const a = sdcppArgs(p, { ...base, init: '/start.png', strength: 0.9, mask: '/mask.png', seamless: ['--circular'] }, (f, n) => `/${f}/${n}`);
    expect(a[a.indexOf('--mask') + 1]).toBe('/mask.png');
    expect(a[a.indexOf('-i') + 1]).toBe('/start.png');
    expect(a).toContain('--circular');
    expect(sdcppArgs(p, { ...base, mask: '/mask.png' }, (f, n) => `/${f}/${n}`)).not.toContain('--mask');
  });
});

// ── Lotus's engine with a stand-in sd-cli ─────────────────────────────────
const FAKES = resolve(import.meta.dir, 'fake-engines');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function engine(env: Record<string, string> = {}) {
  const studio = tmp('studio');
  const argsLog = join(studio, 'sd.args');
  const bin = join(studio, 'Engines', 'stable-diffusion.cpp', 'master-1');
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, 'sd-cli');
  const vars = Object.entries({ FAKE_LOG: argsLog, ...env }).map(([k, v]) => `${k}="${v}" `).join('');
  writeFileSync(exe, `#!/bin/sh\n${vars}exec "${process.execPath}" "${join(FAKES, 'fake-sd-030.ts')}" "$@"\n`);
  chmodSync(exe, 0o755);
  writeFileSync(join(studio, 'Engines', 'builtin.json'), JSON.stringify({ sd: { tag: 'master-1', flavour: 'cuda', dir: bin, exes: { 'sd-cli': exe }, installedAt: 1 } }));
  for (const [f, n] of [['checkpoints', 'm.safetensors'], ['vae', 'v.safetensors']]) { mkdirSync(join(studio, 'Models', 'image', f), { recursive: true }); writeFileSync(join(studio, 'Models', 'image', f, n), 'x'); }
  const kv: Record<string, string> = {};
  const fetched: string[] = [];
  const fetch = (async (url: string) => {
    fetched.push(String(url));
    if (String(url).includes('fail.example')) return new Response('nope', { status: 404 });
    return new Response(new Uint8Array(2048), { headers: { 'content-length': '2048' } });
  }) as unknown as typeof globalThis.fetch;
  const b = new Builtins({ studio, broadcast: () => undefined, kvGet: (k) => kv[k] ?? null, kvSet: (k, v) => { kv[k] = v; }, fetch, machine: async () => ({ os: 'linux', arch: 'x64', gpu: 'nvidia', gpuName: 'RTX', vramGb: 8, unified: false, ramGb: 32 }) as never });
  const db = openDb(join(studio, 'db'));
  const events: Record<string, unknown>[] = [];
  const rpc = async (method: string, a: Record<string, unknown> = {}) => (await builtinRpc(b, db, studio, method, a, (e) => events.push(e))).value as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const calls = () => (existsSync(argsLog) ? readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
  return { b, studio, rpc, calls, fetched, events };
}
const PROFILE: ImageProfile = { id: 'p', name: 'SD 1.5', family: 'sd15', files: { model: 'm.safetensors', vae: 'v.safetensors' } };

describe.skipIf(process.platform === 'win32')('Lotus’s engine with a stand-in sd-cli', () => {
  test('painting over part of a picture and seamless patterns reach sd-cli', async () => {
    const e = engine();
    const r = await e.rpc('image_builtin', { profile: PROFILE, prompt: 'a cat', width: 512, height: 512, count: 1, start: { data: PNG }, mask: { data: PNG }, strength: 0.8, seamless: true });
    expect(r.images.length).toBe(1);
    expect(r.references).toEqual([`Images/${r.dir}/Reference 1.png`]);
    const a = e.calls()[0];
    expect(a[a.indexOf('-i') + 1]).toBe(join(e.studio, 'Images', r.dir, 'Reference 1.png'));
    expect(a[a.indexOf('--strength') + 1]).toBe('0.8');
    expect(a).toContain('--mask');
    expect(a).toContain('--circular');
    // The mask was a temporary file: it is gone afterwards.
    expect(existsSync(a[a.indexOf('--mask') + 1])).toBe(false);
  });

  test('an older build says to update instead of making a wrong picture', async () => {
    const e = engine({ FAKE_HELP: '  --steps\n' });
    await expect(e.rpc('image_builtin', { profile: PROFILE, prompt: 'x', width: 512, height: 512, seamless: true })).rejects.toThrow(/can't make seamless patterns. Update stable-diffusion.cpp/);
    await expect(e.rpc('image_builtin', { profile: PROFILE, prompt: 'x', width: 512, height: 512, start: { data: PNG }, mask: { data: PNG } })).rejects.toThrow(/can't paint over part of a picture/);
    // The engine is free again after refusing.
    expect(e.b.imageEngineBusy()).toBe(false);
    await expect(e.rpc('image_upscale', { data: PNG, model: 'photo' })).rejects.toThrow(/can't upscale with AI/);
  });

  test('AI upscaling downloads Real-ESRGAN once and saves the result next to the picture', async () => {
    const e = engine();
    expect((await e.rpc('image_tools'))['esrgan-photo']).toEqual({ have: false, bytes: 0 });
    const first = await e.rpc('image_builtin', { profile: PROFILE, prompt: 'a lighthouse', width: 512, height: 512, count: 1 });
    const up = await e.rpc('image_upscale', { path: first.images[0].path, model: 'photo', dir: first.dir, genId: 'u1' });
    expect(up.image.path).toBe(`Images/${first.dir}/Output 2.png`);
    expect(e.fetched).toEqual([IMAGE_TOOLS['esrgan-photo'].urls[0]]);
    const a = e.calls().at(-1)!;
    expect(a.slice(0, 2)).toEqual(['-M', 'upscale']);
    expect(a[a.indexOf('--upscale-model') + 1]).toBe(join(e.studio, 'Models', 'image', 'upscale_models', 'RealESRGAN_x4plus.pth'));
    expect(a[a.indexOf('-i') + 1]).toBe(join(e.studio, first.images[0].path));
    expect((await e.rpc('image_tools'))['esrgan-photo'].have).toBe(true);
    // Drawings use the anime model; a second upscale doesn't download again.
    await e.rpc('image_upscale', { data: PNG, model: 'drawing', name: 'cartoon' });
    await e.rpc('image_upscale', { data: PNG, model: 'drawing', name: 'cartoon' });
    expect(e.fetched.filter((u) => u.includes('anime_6B')).length).toBe(1);
    expect(e.events.some((x) => x.type === 'builtin-image' && x.genId === 'u1')).toBe(true);
  });

  test('a helper model falls back to its second link, and a failure is explained plainly', async () => {
    const e = engine();
    const t = IMAGE_TOOLS.birefnet;
    const saved = [...t.urls];
    try {
      t.urls.splice(0, t.urls.length, 'https://fail.example/a.onnx', 'https://ok.example/b.onnx');
      await e.rpc('image_tool_ensure', { id: 'birefnet' });
      expect(e.fetched).toEqual(['https://fail.example/a.onnx', 'https://ok.example/b.onnx']);
      expect(existsSync(join(e.studio, 'Models', 'image', 'tools', 'birefnet.onnx'))).toBe(true);
      const e2 = engine();
      t.urls.splice(0, t.urls.length, 'https://fail.example/c.onnx');
      await expect(e2.rpc('image_tool_ensure', { id: 'birefnet' })).rejects.toThrow(/couldn't download the background remover/);
      await expect(e2.rpc('image_tool_ensure', { id: 'nope' })).rejects.toThrow(/Unknown image tool/);
    } finally { t.urls.splice(0, t.urls.length, ...saved); }
  });
});
