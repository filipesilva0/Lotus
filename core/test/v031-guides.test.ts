// 0.31.0 Guided images: guides (ControlNet) for pose, depth, sketches and outlines on Lotus's engine,
// sized for every kind of computer; the pose stick figure from MediaPipe's points; where faces,
// hands and areas are cut out to be redrawn; outlines and depth from raw pixels (src/images/guides.ts);
// and sd-cli getting the guide (with a stand-in sd-cli).

import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  areaPrompt, areaRegions, areasPrompt, boxAround, depthToGray, edgesFromGray, fixRegions, fromMediaPipe, guideCostNote, guideOnCpu, guideSupport,
  guideToolFor, isUnionFile, looksDarkOnLight, mergeBoxes, POSE_LIMBS, POSE_PRESETS, poseDrawing, posePoints, sdcppGuideCpu, sdcppHasGuides, sizeForShape, workSize,
  type AreaBox,
} from '../../src/images/guides';
import type { PcFacts } from '../../src/images/edit';
import { IMAGE_TOOLS, IMAGE_TOOL_IDS, imageToolPath } from '../../src/images/tools';
import { sdcppArgs, type ImageProfile } from '../../src/models/imageProfiles';
import { licenceUse } from '../../src/models/library';
import { Builtins } from '../src/engines/manager';
import { builtinRpc } from '../src/engines/rpc';
import { openDb } from '../src/db';

const dirs: string[] = [];
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v031-${tag}-`)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } } });

const NO_GPU: PcFacts = { gpu: 'none', vramGb: 0, unified: false };
const GPU4: PcFacts = { gpu: 'nvidia', vramGb: 4, unified: false };
const GPU8: PcFacts = { gpu: 'nvidia', vramGb: 8, unified: false };
const GPU24: PcFacts = { gpu: 'nvidia', vramGb: 24, unified: false };
const MAC16: PcFacts = { gpu: 'apple', vramGb: 16, unified: true };

describe('which guide model goes with which image model', () => {
  test('SD 1.5 has one per kind, SDXL one for all, Z-Image takes the user’s own file, the rest none', () => {
    expect(guideToolFor('sd15', 'pose')).toBe('cn-sd15-pose');
    expect(guideToolFor('sd15', 'edges')).toBe('cn-sd15-edges');
    expect(guideToolFor('sdxl', 'depth')).toBe('cn-sdxl-union');
    expect(guideToolFor('zimage', 'pose')).toBeNull();
    expect(guideToolFor('flux2', 'pose')).toBeNull();
    expect(['sd15', 'sdxl', 'zimage', 'flux1', 'flux2', 'qwen-image', 'sd35'].map((f) => guideSupport(f as never))).toEqual(['download', 'download', 'own-file', 'none', 'none', 'none', 'none']);
    expect(isUnionFile('controlnet-union-sdxl-promax.safetensors')).toBe(true);
    expect(isUnionFile('control_v11p_sd15_openpose.safetensors')).toBe(false);
  });
  test('every helper and guide model allows selling; the non-commercial and AGPL ones are left out', () => {
    for (const id of IMAGE_TOOL_IDS) expect(licenceUse(IMAGE_TOOLS[id].licence)).not.toBe('non-commercial');
    const all = JSON.stringify(IMAGE_TOOLS).toLowerCase();
    for (const bad of ['codeformer', 'insightface', 'yolo', 'cmu-perceptual', 'depth_anything_v2_vitb', 'depth_anything_v2_vitl', 'depth-anything-v2-base', 'depth-anything-v2-large']) expect(all).not.toContain(bad);
    expect(IMAGE_TOOLS['depth-small'].licence).toBe('Apache-2.0');
    expect(IMAGE_TOOLS['cn-sdxl-union'].licence).toBe('Apache-2.0');
    for (const id of ['mp-face', 'mp-hand', 'mp-pose'] as const) expect(IMAGE_TOOLS[id].maker).toMatch(/MediaPipe/);
    expect(imageToolPath(IMAGE_TOOLS['cn-sd15-pose'])).toBe('image/controlnet/control_v11p_sd15_openpose_fp16.safetensors');
    // Every model has a second link except the finders (Google's one storage) and the Real-ESRGANs.
    for (const id of ['depth-small', 'cn-sd15-pose', 'cn-sdxl-union'] as const) expect(IMAGE_TOOLS[id].urls.length).toBe(2);
  });
});

describe('sized for every computer', () => {
  test('without auto-fit, small cards keep the guide model in normal memory', () => {
    expect(guideOnCpu(GPU4, false)).toBe(true);
    expect(guideOnCpu(GPU8, false)).toBe(false);
    expect(guideOnCpu(GPU24, false)).toBe(false);
    // Auto-fit places it by itself; no graphics card or a Mac: nothing to move.
    expect(guideOnCpu(GPU4, true)).toBe(false);
    expect(guideOnCpu(NO_GPU, false)).toBe(false);
    expect(guideOnCpu(MAC16, false)).toBe(false);
  });
  test('the note says what a guide costs on this computer', () => {
    expect(guideCostNote('sdxl', NO_GPU)).toMatch(/2.5 GB.*several minutes/);
    expect(guideCostNote('sdxl', GPU8)).toMatch(/normal memory/);
    expect(guideCostNote('sd15', GPU8)).toBeNull();
    expect(guideCostNote('sdxl', GPU24)).toBeNull();
    expect(guideCostNote('flux2', GPU8)).toBeNull();
  });
  test('the picture takes the guide’s shape at the model’s own area', () => {
    expect(sizeForShape(512, 768, 1024)).toEqual({ width: 832, height: 1280 });
    expect(sizeForShape(1000, 1000, 512)).toEqual({ width: 512, height: 512 });
    const s = sizeForShape(3000, 100, 1024);
    expect(s.width / s.height).toBeLessThanOrEqual(4.2);
    for (const v of Object.values(sizeForShape(777, 333, 768))) expect(v % 64).toBe(0);
  });
});

describe('sd-cli switches for guides', () => {
  const p: ImageProfile = { id: 'p', name: 'SDXL', family: 'sdxl', files: { model: 'm.safetensors' } };
  const base = { prompt: 'x', width: 1024, height: 1024, seed: 1, count: 1, steps: 4, cfg: 6, sampler: 'euler', scheduler: 'normal', output: '/o.png' };
  test('the build’s own names', () => {
    expect(sdcppHasGuides('  --control-net <path>\n  --control-image <path>')).toBe(true);
    expect(sdcppHasGuides('  --steps')).toBe(false);
    expect(sdcppGuideCpu('  --control-net-cpu  deprecated')).toEqual(['--control-net-cpu']);
    expect(sdcppGuideCpu('  --backend  runtime backend')).toEqual(['--backend', 'controlnet=cpu']);
    expect(sdcppGuideCpu('  --steps')).toEqual([]);
  });
  test('model, picture, strength, kind and memory switch', () => {
    const a = sdcppArgs(p, { ...base, control: { net: '/cn.safetensors', image: '/g.png', strength: 0.8, type: 'openpose' }, controlCpu: ['--control-net-cpu'] }, (f, n) => `/${f}/${n}`);
    expect(a[a.indexOf('--control-net') + 1]).toBe('/cn.safetensors');
    expect(a[a.indexOf('--control-image') + 1]).toBe('/g.png');
    expect(a[a.indexOf('--control-strength') + 1]).toBe('0.8');
    expect(a[a.indexOf('--control-type') + 1]).toBe('openpose');
    expect(a).toContain('--control-net-cpu');
    expect(sdcppArgs(p, base, (f, n) => `/${f}/${n}`).join(' ')).not.toContain('control');
    // Strength is kept between 0 and 2.
    const b = sdcppArgs(p, { ...base, control: { net: '/c', image: '/g', strength: 9 } }, (f, n) => `/${f}/${n}`);
    expect(b[b.indexOf('--control-strength') + 1]).toBe('2');
    expect(b).not.toContain('--control-type');
  });
});

describe('poses', () => {
  test('MediaPipe’s 33 points become OpenPose’s 18, with the neck between the shoulders', () => {
    const lm = Array.from({ length: 33 }, (_, i) => ({ x: i / 40, y: 0.5, visibility: 0.9 }));
    lm[11] = { x: 0.6, y: 0.3, visibility: 0.9 }; lm[12] = { x: 0.4, y: 0.3, visibility: 0.9 };
    lm[7] = { x: 0.1, y: 0.1, visibility: 0.1 }; // the left ear, barely visible
    const sk = fromMediaPipe(lm);
    expect(sk.length).toBe(18);
    expect(sk[1]).toEqual({ x: 0.5, y: 0.3 });
    expect(sk[2]).toEqual({ x: 0.4, y: 0.3 }); // the person's right shoulder is MediaPipe's 12
    expect(sk[5]).toEqual({ x: 0.6, y: 0.3 });
    expect(sk[17]).toBeNull();
    // Without both shoulders there is no neck.
    lm[12] = { x: 0.4, y: 0.3, visibility: 0 };
    expect(fromMediaPipe(lm)[1]).toBeNull();
  });
  test('presets are complete and the drawing scales with the picture', () => {
    for (const p of POSE_PRESETS) expect(posePoints([p.pose])).toBe(18);
    const d = poseDrawing([POSE_PRESETS[0].pose], 512, 768);
    expect(d.lines.length).toBe(POSE_LIMBS.length);
    expect(d.dots.length).toBe(18);
    expect(poseDrawing([POSE_PRESETS[0].pose], 1024, 1536).width).toBeGreaterThan(d.width);
    expect(poseDrawing([POSE_PRESETS[0].pose, POSE_PRESETS[1].pose], 512, 512).dots.length).toBe(36);
  });
});

describe('fixing faces and hands', () => {
  test('one face found twice becomes one; separate faces stay separate', () => {
    expect(mergeBoxes([{ x: 10, y: 10, w: 50, h: 50 }, { x: 15, y: 12, w: 50, h: 50 }, { x: 300, y: 10, w: 40, h: 40 }]).length).toBe(2);
  });
  test('square cut-outs with room around, inside the picture, the biggest first, small noise dropped', () => {
    const r = fixRegions([{ x: 900, y: 10, w: 80, h: 100 }, { x: 100, y: 100, w: 200, h: 220 }, { x: 5, y: 5, w: 4, h: 4 }], 1000, 800, 'face', 1024);
    expect(r.length).toBe(2);
    expect(r[0].w).toBeGreaterThan(r[1].w);
    for (const x of r) {
      expect(x.w).toBe(x.h);
      expect(x.x).toBeGreaterThanOrEqual(0); expect(x.y).toBeGreaterThanOrEqual(0);
      expect(x.x + x.w).toBeLessThanOrEqual(1000); expect(x.y + x.h).toBeLessThanOrEqual(800);
      expect(x.workW % 64).toBe(0);
    }
    // A small face is enlarged to at least 512 so there is room for detail; never past the model's size.
    expect(r[1].workW).toBe(512);
    expect(fixRegions([{ x: 0, y: 0, w: 900, h: 900 }], 1000, 1000, 'face', 512)[0].workW).toBe(512);
    // At most 6 faces and 4 hands.
    const many = Array.from({ length: 10 }, (_, i) => ({ x: i * 95, y: 10, w: 60, h: 60 }));
    expect(fixRegions(many, 1000, 1000, 'face', 512).length).toBe(6);
    expect(fixRegions(many, 1000, 1000, 'hand', 512).length).toBe(4);
  });
  test('a hand’s box from its points', () => {
    expect(boxAround([{ x: 0.1, y: 0.2 }, { x: 0.3, y: 0.5 }], 100, 100)).toEqual({ x: 10, y: 20, w: 20, h: 30 });
    expect(boxAround([], 100, 100)).toBeNull();
  });
  test('work sizes keep the shape and stay multiples of 64', () => {
    expect(workSize(300, 300, 1024)).toEqual({ workW: 576, workH: 576 });
    const wide = workSize(800, 200, 1024);
    expect(wide.workW).toBe(1024); expect(wide.workH).toBe(256);
  });
});

describe('areas with their own prompt', () => {
  const areas: AreaBox[] = [
    { id: 'a', x: 0.1, y: 0.1, w: 0.3, h: 0.4, prompt: 'a red car' },
    { id: 'b', x: 0.6, y: 0.5, w: 0.3, h: 0.3, prompt: '  ' },
    { id: 'c', x: 0.5, y: 0.1, w: 0.01, h: 0.3, prompt: 'too thin' },
  ];
  test('empty and tiny areas are skipped; the rest grow a little to blend', () => {
    const r = areaRegions(areas, 1000, 1000, 1024);
    expect(r.length).toBe(1);
    expect(r[0].x).toBeLessThan(100); expect(r[0].w).toBeGreaterThan(300);
    expect(r[0].prompt).toBe('a red car');
  });
  test('prompts: the scene gets every area’s words once, each area its own words first', () => {
    expect(areasPrompt('a street at dusk', [areas[0], { ...areas[0], id: 'd', prompt: 'A red car' }, areas[1]])).toBe('a street at dusk, a red car');
    expect(areaPrompt('watercolour', 'a red car')).toBe('a red car, watercolour');
    expect(areaPrompt('', 'a red car')).toBe('a red car');
  });
});

describe('outlines and depth from pixels', () => {
  test('a bright square on black gives its outline, not its inside', () => {
    const w = 40, h = 40;
    const g = new Uint8Array(w * h);
    for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) g[y * w + x] = 255;
    const e = edgesFromGray(g, w, h, 0.1);
    expect(e[20 * w + 10]).toBe(255); // on the edge
    expect(e[20 * w + 20]).toBe(0); // inside
    expect(e[2 * w + 2]).toBe(0); // outside
    expect(edgesFromGray(new Uint8Array(w * h).fill(90), w, h).some((v) => v)).toBe(false);
  });
  test('depth numbers become grey levels, near white and far black', () => {
    expect([...depthToGray([0, 5, 10])]).toEqual([0, 128, 255]);
    expect([...depthToGray([3, 3])]).toEqual([0, 0]);
    expect([...depthToGray([1, Number.NaN, 2])]).toEqual([0, 0, 255]);
  });
  test('a drawing on a white page is turned round for the sketch guide', () => {
    expect(looksDarkOnLight(new Uint8Array(100).fill(240))).toBe(true);
    expect(looksDarkOnLight(new Uint8Array(100).fill(10))).toBe(false);
  });
});

// ── Lotus's engine with a stand-in sd-cli ─────────────────────────────────
const FAKES = resolve(import.meta.dir, 'fake-engines');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const GUIDE_HELP = '  --mask <path>\n  --control-net <path>\n  --control-image <path>\n  --control-strength <float>\n  --control-type <string>\n  --control-net-cpu\n';

function engine(o: { help?: string; vramGb?: number; autoFit?: boolean } = {}) {
  const studio = tmp('studio');
  const argsLog = join(studio, 'sd.args');
  const bin = join(studio, 'Engines', 'stable-diffusion.cpp', 'master-1');
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, 'sd-cli');
  const env: Record<string, string> = { FAKE_LOG: argsLog, FAKE_HELP: o.help ?? GUIDE_HELP, ...(o.autoFit === false ? { FAKE_NO_AUTOFIT: '1' } : {}) };
  const vars = Object.entries(env).map(([k, v]) => `${k}="${v}" `).join('');
  writeFileSync(exe, `#!/bin/sh\n${vars}exec "${process.execPath}" "${join(FAKES, 'fake-sd-030.ts')}" "$@"\n`);
  chmodSync(exe, 0o755);
  writeFileSync(join(studio, 'Engines', 'builtin.json'), JSON.stringify({ sd: { tag: 'master-1', flavour: 'cuda', dir: bin, exes: { 'sd-cli': exe }, installedAt: 1 } }));
  for (const [f, n] of [['checkpoints', 'm.safetensors'], ['checkpoints', 'xl.safetensors'], ['controlnet', 'my-guide.safetensors']]) { mkdirSync(join(studio, 'Models', 'image', f), { recursive: true }); writeFileSync(join(studio, 'Models', 'image', f, n), 'x'); }
  const kv: Record<string, string> = {};
  const fetched: string[] = [];
  const fetch = (async (url: string) => { fetched.push(String(url)); return new Response(new Uint8Array(2048), { headers: { 'content-length': '2048' } }); }) as unknown as typeof globalThis.fetch;
  const b = new Builtins({ studio, broadcast: () => undefined, kvGet: (k) => kv[k] ?? null, kvSet: (k, v) => { kv[k] = v; }, fetch, machine: async () => ({ os: 'linux', arch: 'x64', gpu: 'nvidia', gpuName: 'RTX', vramGb: o.vramGb ?? 8, unified: false, ramGb: 32 }) as never });
  const db = openDb(join(studio, 'db'));
  const events: Record<string, unknown>[] = [];
  const rpc = async (method: string, a: Record<string, unknown> = {}) => (await builtinRpc(b, db, studio, method, a, (e) => events.push(e))).value as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const calls = () => (existsSync(argsLog) ? readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
  return { b, studio, rpc, calls, fetched, events };
}
const SD15: ImageProfile = { id: 'p', name: 'SD 1.5', family: 'sd15', files: { model: 'm.safetensors' } };
const SDXL: ImageProfile = { id: 'x', name: 'SDXL', family: 'sdxl', files: { model: 'xl.safetensors' } };

describe.skipIf(process.platform === 'win32')('guides on Lotus’s engine with a stand-in sd-cli', () => {
  test('SD 1.5: the pose guide is downloaded once, kept next to the pictures and handed to sd-cli', async () => {
    const e = engine();
    const r = await e.rpc('image_builtin', { genId: 'g1', profile: SD15, prompt: 'a dancer', width: 512, height: 768, count: 1, guide: { kind: 'pose', image: { data: PNG }, strength: 0.9 } });
    expect(r.images.length).toBe(1);
    expect(e.fetched).toEqual([IMAGE_TOOLS['cn-sd15-pose'].urls[0]]);
    const a = e.calls()[0];
    expect(a[a.indexOf('--control-net') + 1]).toBe(join(e.studio, 'Models', 'image', 'controlnet', 'control_v11p_sd15_openpose_fp16.safetensors'));
    expect(a[a.indexOf('--control-image') + 1]).toBe(join(e.studio, 'Images', r.dir, 'Guide 1.png'));
    expect(a[a.indexOf('--control-strength') + 1]).toBe('0.9');
    expect(a).not.toContain('--control-type');
    expect(e.events.some((x) => x.type === 'image-tool' && x.genId === 'g1')).toBe(true);
    // Another kind downloads its own model; the same kind again downloads nothing.
    await e.rpc('image_builtin', { profile: SD15, prompt: 'a dancer', width: 512, height: 768, guide: { kind: 'pose', image: { data: PNG } } });
    await e.rpc('image_builtin', { profile: SD15, prompt: 'a room', width: 512, height: 512, guide: { kind: 'depth', image: { data: PNG } } });
    expect(e.fetched.length).toBe(2);
    // Without a strength, the kind's own default.
    expect(e.calls()[2][e.calls()[2].indexOf('--control-strength') + 1]).toBe('0.8');
  });

  test('SDXL: one union model for every kind, told the kind; small cards keep it in normal memory', async () => {
    const e = engine({ vramGb: 6, autoFit: false });
    await e.rpc('image_builtin', { profile: SDXL, prompt: 'a castle', width: 1024, height: 1024, guide: { kind: 'sketch', image: { data: PNG } } });
    await e.rpc('image_builtin', { profile: SDXL, prompt: 'a castle', width: 1024, height: 1024, guide: { kind: 'edges', image: { data: PNG } } });
    expect(e.fetched).toEqual([IMAGE_TOOLS['cn-sdxl-union'].urls[0]]);
    const [a, b] = e.calls();
    expect(a[a.indexOf('--control-type') + 1]).toBe('scribble');
    expect(b[b.indexOf('--control-type') + 1]).toBe('canny');
    expect(a).toContain('--control-net-cpu');
    // With auto-fit sd.cpp places it by itself; a bigger card keeps it on the graphics card.
    const fit = engine({ vramGb: 6 });
    await fit.rpc('image_builtin', { profile: SDXL, prompt: 'x', width: 1024, height: 1024, guide: { kind: 'depth', image: { data: PNG } } });
    expect(fit.calls()[0]).not.toContain('--control-net-cpu');
    const big = engine({ vramGb: 16, autoFit: false });
    await big.rpc('image_builtin', { profile: SDXL, prompt: 'x', width: 1024, height: 1024, guide: { kind: 'depth', image: { data: PNG } } });
    expect(big.calls()[0]).not.toContain('--control-net-cpu');
  });

  test('a guide file the user added is used as it is; models without guides say what works', async () => {
    const e = engine();
    await e.rpc('image_builtin', { profile: SDXL, prompt: 'x', width: 1024, height: 1024, guide: { kind: 'pose', image: { data: PNG }, file: 'my-guide.safetensors' } });
    expect(e.fetched).toEqual([]);
    const a = e.calls()[0];
    expect(a[a.indexOf('--control-net') + 1]).toBe(join(e.studio, 'Models', 'image', 'controlnet', 'my-guide.safetensors'));
    expect(a).not.toContain('--control-type');
    await expect(e.rpc('image_builtin', { profile: SDXL, prompt: 'x', width: 64, height: 64, guide: { kind: 'pose', image: { data: PNG }, file: '../../secret' } })).rejects.toThrow(/outside the Models folder/);
    await expect(e.rpc('image_builtin', { profile: SDXL, prompt: 'x', width: 64, height: 64, guide: { kind: 'pose', image: { data: PNG }, file: 'gone.safetensors' } })).rejects.toThrow(/no longer in Models/);
    const flux: ImageProfile = { id: 'f', name: 'FLUX.2', family: 'flux2', files: { model: 'xl.safetensors' } };
    await expect(e.rpc('image_builtin', { profile: { ...flux, files: { model: 'm.safetensors' } }, prompt: 'x', width: 64, height: 64, guide: { kind: 'pose', image: { data: PNG } } })).rejects.toThrow(/Guides work with SD 1.5, SDXL and Z-Image|missing/);
    await expect(e.rpc('image_builtin', { profile: SD15, prompt: 'x', width: 64, height: 64, guide: { kind: 'nope', image: { data: PNG } } })).rejects.toThrow(/Unknown kind of guide/);
  });

  test('an older build says to update', async () => {
    const e = engine({ help: '  --steps\n' });
    await expect(e.rpc('image_builtin', { profile: SD15, prompt: 'x', width: 512, height: 512, guide: { kind: 'pose', image: { data: PNG } } })).rejects.toThrow(/can't use guides. Update stable-diffusion.cpp/);
    expect(e.b.imageEngineBusy()).toBe(false);
  });
});
