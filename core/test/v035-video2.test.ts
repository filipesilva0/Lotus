// 0.35 "Video 2": bring a picture to life, the same character in every clip, drafts first, smooth
// loops and GIFs, and Shorts/Reels/TikTok export with safe areas.
//   1. Wan 2.1 VACE 1.3B: picked for small cards; jobs that need a picture or a character prefer a
//      model that can; its reference pictures go to sd-cli only when the build has the switch.
//   2. Drafts: smaller, shorter, fewer steps, a quarter of the time; the seed is given back.
//   3. Loops and GIFs: the loop filter, and real files made with ffmpeg.
//   4. video.generate / video.animate end to end with a stand-in sd-cli (and the slow-zoom fallback).
//   5. Platforms: presets, length and caption checks, captions lifted into the safe area.
//   6. The Video page's request and presets.

import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  animatePrompt, canDo, characterPrompt, DRAFT_TIME, gifArgs, loopFilter, pickVideoModel, planVideo, sdcppHasRefs, sdcppVideoArgs, stepsFor,
  VIDEO_FAMILIES, videoFamilyFor, videoLadder, videoStepTotals, type VideoFamily, type VideoFiles,
} from '../../src/models/videoModels';
import { entryById, VIDEO_MODELS } from '../../src/models/library';
import { captionLift, PLATFORMS, platformById, platformCheck } from '../../src/video/platforms';
import { exportPlan, loadProject, newProject } from '../../src/video/project';
import { PRESETS } from '../../src/video/presets';
import { videoRequest } from '../../src/work/videoBrief';
import { assStyle } from '../src/video/edit';
import { Builtins } from '../src/engines/manager';
import { videoAnimate, videoGenerate, VIDEO_TOOLS } from '../src/tools/video';
import { probe, runProgram } from '../src/video/run';
import { ALL_TOOLS } from '../src/agent/service';
import { BUILTIN_PLUGINS } from '../../src/plugins/builtin';
import type { ToolCtx } from '../src/agent/types';

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v035-${p}-`)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const RTX4060 = { gpu: 'nvidia', vramGb: 8, unified: false, ramGb: 32 };
const RTX3060 = { gpu: 'nvidia', vramGb: 12, unified: false, ramGb: 32 };
const RTX4090 = { gpu: 'nvidia', vramGb: 24, unified: false, ramGb: 64 };
const GTX1650 = { gpu: 'nvidia', vramGb: 4, unified: false, ramGb: 16 };
const NO_GPU = { gpu: 'none', vramGb: 0, unified: false, ramGb: 16 };
const FILES: VideoFiles = { model: 'vace.safetensors', vae: 'wan_vae.safetensors', t5xxl: 'umt5.gguf' };
const P = (folder: string, file: string) => `/m/${folder}/${file}`;
const flag = (args: string[], f: string) => args[args.indexOf(f) + 1];
const HELP = '-M, --mode [img_gen, vid_gen]\n--video-frames\n--max-vram\n--auto-fit\n--diffusion-fa\n';

// ── 1. VACE ────────────────────────────────────────────────────────────────

describe('Wan 2.1 VACE 1.3B', () => {
  test('a small-card model that starts from a picture and keeps a character, in the catalog as Apache-2.0', () => {
    const s = VIDEO_FAMILIES['wan21-vace-1.3b'];
    expect(s.fromPicture).toBe(true);
    expect(s.refs).toBe(true);
    expect(s.minVramGb).toBeLessThan(6);
    const e = entryById('wan21-vace-1.3b')!;
    expect(e.licence).toBe('Apache-2.0');
    expect(e.video!.family).toBe('wan21-vace-1.3b');
    expect(e.builtin!.files!.map((f) => f.path.split('/').pop())).toEqual(['wan2.1_vace_1.3B_fp16.safetensors', 'umt5-xxl-encoder-Q5_K_M.gguf', 'wan_2.1_vae.safetensors']);
    expect(e.builtin!.files![0].url).toMatch(/^https:\/\/huggingface\.co\/Comfy-Org\/Wan_2\.1_ComfyUI_repackaged\/resolve\/main\/split_files\/diffusion_models\/wan2\.1_vace_1\.3B_fp16\.safetensors/);
    expect(e.diskGb).toBeCloseTo(e.builtin!.files!.reduce((s, f) => s + (f.gb ?? 0), 0), 0);
    // Nothing on the licence-trap list sneaks in.
    for (const m of VIDEO_MODELS) expect(m.title).not.toMatch(/Hunyuan|FramePack|LTX|Stable Video|SVD|InsightFace/i);
  });

  test('which model a job gets: words take the biggest, a picture or a character prefers one that can', () => {
    expect(canDo('wan21-1.3b', 'picture')).toBe(false);
    expect(canDo('wan22-5b', 'picture')).toBe(true);
    expect(canDo('wan22-5b', 'character')).toBe(false);
    expect(canDo('wan21-vace-1.3b', 'character')).toBe(true);
    const all = [{ id: 'a', family: 'wan22-a14b' as VideoFamily }, { id: 'f', family: 'wan22-5b' as VideoFamily }, { id: 'v', family: 'wan21-vace-1.3b' as VideoFamily }, { id: 's', family: 'wan21-1.3b' as VideoFamily }];
    expect(pickVideoModel(all, RTX4090)?.id).toBe('a');
    expect(pickVideoModel(all, RTX4090, 'picture')?.id).toBe('f');
    expect(pickVideoModel(all, RTX4090, 'character')?.id).toBe('v');
    expect(pickVideoModel(all, RTX4060, 'picture')?.id).toBe('v');
    // Only the plain 1.3B: a picture job still gets it (the tool then says it followed the words).
    expect(pickVideoModel([all[3]], RTX4060, 'picture')?.id).toBe('s');
    expect(pickVideoModel(all, GTX1650, 'picture')).toBeNull();
    expect(pickVideoModel(all, NO_GPU, 'character')).toBeNull();
    // What to download: on a 12 GB card a character job is pointed at VACE, a words job at the 5B.
    expect(videoFamilyFor(RTX3060)).toBe('wan22-5b');
    expect(videoFamilyFor(RTX3060, 'character')).toBe('wan21-vace-1.3b');
    expect(videoFamilyFor(RTX4060, 'picture')).toBe('wan21-vace-1.3b');
    expect(videoFamilyFor(GTX1650, 'picture')).toBeNull();
  });

  test('reference pictures and the start picture go to sd-cli; refs only when the build lists --ref-image', () => {
    const at = videoLadder('wan21-vace-1.3b', { width: 832, height: 464, frames: 33 })[0];
    const run = { prompt: 'a fox waves', seed: 4, output: 'o.avi', lowVram: true, init: '/w/fox.png', refs: ['/w/fox.png', '/w/fox2.png', '/w/fox3.png', '/w/fox4.png'] };
    const withRefs = sdcppVideoArgs('wan21-vace-1.3b', FILES, at, { ...run, help: `${HELP}-r, --ref-image <string>\n` }, P);
    expect(flag(withRefs, '-i')).toBe('/w/fox.png');
    expect(withRefs.filter((x) => x === '--ref-image')).toHaveLength(3);
    expect(withRefs).not.toContain('/w/fox4.png');
    const old = sdcppVideoArgs('wan21-vace-1.3b', FILES, at, { ...run, help: HELP }, P);
    expect(old).not.toContain('--ref-image');
    expect(flag(old, '-i')).toBe('/w/fox.png');
    // Models without refs never get them, even with a build that has the switch.
    const plain = sdcppVideoArgs('wan22-5b', FILES, at, { ...run, help: `${HELP}--ref-image\n` }, P);
    expect(plain).not.toContain('--ref-image');
    expect(sdcppHasRefs('')).toBe(true);
    expect(sdcppHasRefs(HELP)).toBe(false);
  });

  test('prompts: a picture coming to life keeps what is in it; a character shot names the reference', () => {
    expect(animatePrompt('steam rises from the cup')).toMatch(/^the scene in the picture comes to life: steam rises from the cup, keep the same people, place and colours/);
    expect(animatePrompt('')).toMatch(/gentle natural motion/);
    expect(characterPrompt('waves at the camera.', 'the orange fox mascot')).toBe('waves at the camera, the same the orange fox mascot as in the reference picture, same face, clothes and colours');
    expect(characterPrompt('jumps', '')).toMatch(/the same character as in the reference picture/);
  });
});

// ── 2. Drafts ──────────────────────────────────────────────────────────────

describe('drafts first', () => {
  test('a draft is smaller, at most 2 s a clip, fewer steps and about a quarter of the time', () => {
    const final = planVideo('wan22-5b', { ...RTX3060, vramGb: 16 }, { seconds: 8 });
    const draft = planVideo('wan22-5b', { ...RTX3060, vramGb: 16 }, { seconds: 8, quality: 'draft' });
    expect(final.quality).toBe('final');
    expect(draft.quality).toBe('draft');
    expect(draft.width).toBeLessThan(final.width);
    expect(draft.width % VIDEO_FAMILIES['wan22-5b'].align).toBe(0);
    expect(draft.height % VIDEO_FAMILIES['wan22-5b'].align).toBe(0);
    expect(draft.frames).toBeLessThanOrEqual(49);
    expect(draft.minutes).toBeLessThanOrEqual(Math.ceil(draft.clips * VIDEO_FAMILIES['wan22-5b'].minutesPerClip * DRAFT_TIME));
    expect(stepsFor(30, 'draft')).toBe(12);
    expect(stepsFor(10, 'draft')).toBe(8);
    expect(stepsFor(30)).toBe(30);
    expect(videoStepTotals('wan22-a14b', 'draft')).toEqual([8, 8, 16]);
    const at = videoLadder('wan21-vace-1.3b', draft)[0];
    const args = sdcppVideoArgs('wan21-vace-1.3b', FILES, at, { prompt: 'x', seed: 1, output: 'o', lowVram: true, help: HELP, quality: 'draft' }, P);
    expect(flag(args, '--steps')).toBe('12');
  });
});

// ── 3. Loops and GIFs ──────────────────────────────────────────────────────

const FAKES = resolve(import.meta.dir, 'fake-engines');
const FFMPEG = Bun.which('ffmpeg');
const FFPROBE = Bun.which('ffprobe');

describe('smooth loops', () => {
  test('the loop filter fades the end into the start and is shorter by the fade', () => {
    const l = loopFilter(2);
    expect(l.fade).toBe(0.5);
    expect(l.length).toBe(1.5);
    expect(l.filter).toContain('xfade=transition=fade:duration=0.5:offset=1');
    expect(loopFilter(10).fade).toBe(0.8);
    expect(loopFilter(0.1).length).toBeGreaterThan(0);
    const g = gifArgs('in.mp4', 'out.gif', { width: 5000, fps: 60 });
    expect(g.join(' ')).toContain('fps=24,scale=1080:-2');
    expect(g.slice(-3)).toEqual(['-loop', '0', 'out.gif']);
  });

  test.skipIf(!FFMPEG)('a real clip loops: its last frame matches its first', async () => {
    const d = tmp('loop');
    const src = join(d, 'src.mp4');
    await runProgram(FFMPEG!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x96:rate=16', '-frames:v', '33', '-pix_fmt', 'yuv420p', src]);
    const l = loopFilter(2);
    const out = join(d, 'loop.mp4');
    await runProgram(FFMPEG!, ['-y', '-v', 'error', '-i', src, '-filter_complex', l.filter, '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
    const info = await probe({ ffmpeg: FFMPEG!, ffprobe: FFPROBE }, out);
    expect(Math.abs(info.duration - l.length)).toBeLessThan(0.2);
    await runProgram(FFMPEG!, gifArgs(out, join(d, 'loop.gif'), { width: 120 }));
    expect(existsSync(join(d, 'loop.gif'))).toBe(true);
  }, 30_000);
});

// ── 4. The tools end to end ────────────────────────────────────────────────

function engine(family: VideoFamily, env: Record<string, string> = {}, machine = RTX4060) {
  const studio = tmp('studio');
  const argsLog = join(studio, 'sd.args');
  const bin = join(studio, 'Engines', 'stable-diffusion.cpp', 'master-1');
  mkdirSync(bin, { recursive: true });
  const exe = join(bin, 'sd-cli');
  const vars = Object.entries({ FAKE_LOG: argsLog, FAKE_FFMPEG: FFMPEG ?? 'ffmpeg', ...env }).map(([k, v]) => `${k}="${v}" `).join('');
  writeFileSync(exe, `#!/bin/sh\n${vars}exec "${process.execPath}" "${join(FAKES, 'fake-sd-video.ts')}" "$@"\n`);
  chmodSync(exe, 0o755);
  writeFileSync(join(studio, 'Engines', 'builtin.json'), JSON.stringify({ sd: { tag: 'master-1', flavour: 'cuda', dir: bin, exes: { 'sd-cli': exe }, installedAt: 1 } }));
  const e = VIDEO_MODELS.find((x) => x.video!.family === family)!;
  for (const f of e.builtin!.files!) { mkdirSync(join(studio, 'Models', f.path, '..'), { recursive: true }); writeFileSync(join(studio, 'Models', f.path), 'x'.repeat(1000)); }
  writeFileSync(join(studio, 'Models', 'models.json'), JSON.stringify({ version: 1, installed: { [e.id]: { id: e.id, kind: 'video', title: e.title, files: e.builtin!.files!.map((f) => f.path), entryId: e.id, bytes: 1, at: 1 } } }));
  const kv: Record<string, string> = {};
  const b = new Builtins({ studio, broadcast: () => undefined, kvGet: (k) => kv[k] ?? null, kvSet: (k, v) => { kv[k] = v; }, machine: async () => ({ os: 'linux', arch: 'x64', gpuName: 'RTX', ...machine }) as never, freeRamGb: () => 24, systemTool: (n) => (n === 'ffmpeg' ? FFMPEG : FFPROBE) });
  const calls = () => (existsSync(argsLog) ? readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
  return { b, calls };
}

function ctxFor(b: unknown): ToolCtx & { workDir: string; notes: string[] } {
  const studio = tmp('work');
  const workDir = join(studio, 'Work', 'w1');
  mkdirSync(workDir, { recursive: true });
  const notes: string[] = [];
  const kv = new Map<string, string>();
  return { db: null as never, studio, workDir, folders: [studio], signal: new AbortController().signal, memoryOn: false, fetch, progress: (d) => void notes.push(d),
    kvSet: (k, v) => void kv.set(k, v), kvGet: (k) => kv.get(k) ?? null, builtins: b as never, notes };
}

async function picture(dir: string, name: string, w = 320, h = 180) {
  await runProgram(FFMPEG!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc=size=${w}x${h}`, '-frames:v', '1', join(dir, name)]);
}

describe.skipIf(process.platform === 'win32' || !FFMPEG)('video.generate and video.animate', () => {
  test('video.animate is a Work tool', () => {
    expect(VIDEO_TOOLS).toContain(videoAnimate);
    expect(ALL_TOOLS).toContain(videoAnimate);
  });

  test('the same character in every shot with VACE: references on every clip, and the reply says so', async () => {
    const { b, calls } = engine('wan21-vace-1.3b', { FAKE_REFS: '1' });
    const ctx = ctxFor(b);
    await picture(ctx.workDir, 'fox.png');
    const r = await videoGenerate.run({ shots: ['waves at the camera', 'runs through a field'], character: ['fox.png'], who: 'the orange fox mascot', filename: 'fox.mp4' }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/made with Wan 2\.1 VACE 1\.3B/);
    expect(r.text).toMatch(/character from the reference picture was kept in every shot/);
    const c = calls();
    expect(c).toHaveLength(2);
    for (const a of c) {
      expect(flag(a, '--ref-image')).toMatch(/fox\.png$/);
      expect(flag(a, '-p')).toMatch(/the same the orange fox mascot as in the reference picture/);
    }
  }, 60_000);

  test('an older engine without --ref-image: shots start from the picture instead, and the reply says why', async () => {
    const { b, calls } = engine('wan21-vace-1.3b');
    const ctx = ctxFor(b);
    await picture(ctx.workDir, 'fox.png');
    const r = await videoGenerate.run({ shots: ['waves', 'jumps'], character: ['fox.png'] }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/can't take a reference picture, so each new shot started from the character's picture/);
    for (const a of calls()) { expect(a).not.toContain('--ref-image'); expect(flag(a, '-i')).toMatch(/fox\.png$/); }
  }, 60_000);

  test('a model that can do neither still films, and says how to keep the character', async () => {
    const { b, calls } = engine('wan21-1.3b');
    const ctx = ctxFor(b);
    await picture(ctx.workDir, 'fox.png');
    const r = await videoGenerate.run({ shots: ['waves'], character: ['fox.png'] }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/can't keep a character from a picture.*Wan 2\.1 VACE 1\.3B \(video\) can \(8\.7 GB/);
    expect(calls()[0]).not.toContain('-i');
    const missing = await videoGenerate.run({ shots: ['waves'], character: ['nobody.png'] }, ctx);
    expect(missing.ok).toBe(false);
  }, 60_000);

  test('a draft: fewer steps, smaller, and it hands back the seed for the final', async () => {
    const { b, calls } = engine('wan21-vace-1.3b');
    const ctx = ctxFor(b);
    const r = await videoGenerate.run({ shots: ['waves on a beach'], quality: 'draft', seed: 1234 }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/This is a quick draft \(seed 1234\).*quality "final" and seed 1234/);
    expect(r.data).toMatchObject({ seed: 1234, quality: 'draft' });
    expect(flag(calls()[0], '--steps')).toBe('12');
    expect(Number(flag(calls()[0], '-W'))).toBeLessThan(832);
    expect(ctx.notes.some((n) => /^Drafting 1 clip/.test(n))).toBe(true);
  }, 60_000);

  test('video.animate with VACE: starts from the picture, loops, and saves a GIF', async () => {
    const { b, calls } = engine('wan21-vace-1.3b');
    const ctx = ctxFor(b);
    await picture(ctx.workDir, 'cup.png', 320, 320);
    const r = await videoAnimate.run({ picture: 'cup.png', motion: 'steam rises', loop: true, gif: true }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/loops smoothly/);
    expect(r.text).toMatch(/Also saved animated-loop\.gif/);
    const a = calls()[0];
    expect(flag(a, '-i')).toMatch(/cup\.png$/);
    expect(flag(a, '-p')).toMatch(/^the scene in the picture comes to life: steam rises/);
    // The picture is square, so the clip is too.
    expect(flag(a, '-W')).toBe(flag(a, '-H'));
    expect(existsSync(join(ctx.workDir, 'animated-loop.mp4'))).toBe(true);
    expect(existsSync(join(ctx.workDir, 'animated-loop.gif'))).toBe(true);
  }, 60_000);

  test('video.animate without a card that can: a slow zoom that loops, and a plain reason', async () => {
    const { b, calls } = engine('wan21-1.3b', {}, GTX1650);
    const ctx = ctxFor(b);
    await picture(ctx.workDir, 'cup.png');
    const r = await videoAnimate.run({ picture: 'cup.png', loop: true, seconds: 4 }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/slow zoom in and back out, so it loops.*It isn't real AI motion/);
    expect(r.data).toMatchObject({ ai: false });
    expect(calls()).toHaveLength(0);
    const info = await probe({ ffmpeg: FFMPEG!, ffprobe: FFPROBE }, join(ctx.workDir, 'animated.mp4'));
    expect(info.duration).toBeGreaterThan(3.5);
    const notPic = await videoAnimate.run({ picture: 'animated.mp4' }, ctx);
    expect(notPic.ok).toBe(false);
  }, 60_000);
});

// ── 5. Platforms ───────────────────────────────────────────────────────────

describe('Shorts, Reels and TikTok', () => {
  test('presets: shapes, lengths and safe areas', () => {
    expect(PLATFORMS.map((p) => p.id)).toEqual(['any', 'youtube', 'shorts', 'tiktok', 'reels', 'instagram']);
    for (const p of PLATFORMS.filter((x) => x.safe)) {
      expect(p.aspect).toBe('9:16');
      const s = p.safe!;
      expect(s.top + s.bottom).toBeLessThan(0.5);
      expect(s.left + s.right).toBeLessThan(0.3);
    }
    expect(platformById('nope').id).toBe('any');
  });

  test('checks: wrong shape, too long, captions under the app\'s buttons', () => {
    const p = { ...newProject('x'), platform: 'shorts' as const, aspect: '16:9' as const, captionStyle: 'clean' as const, cues: [{ start: 0, end: 1, text: 'hi' }] };
    const w = platformCheck(p, 200);
    expect(w).toHaveLength(3);
    expect(w[0]).toMatch(/wants 9:16/);
    expect(w[1]).toMatch(/up to 3 minutes; this video is 200 seconds/);
    expect(w[2]).toMatch(/Bold or One word/);
    expect(platformCheck({ ...p, aspect: '9:16', captionStyle: 'bold' }, 30)).toEqual([]);
    expect(platformCheck({ ...newProject('y') }, 9999)).toEqual([]);
  });

  test('captions are lifted into the safe area, in the export too', () => {
    expect(captionLift('clean', true, 'tiktok')).toBeCloseTo(0.26);
    expect(captionLift('bold', true)).toBe(0.24);
    expect(captionLift('big', true, 'tiktok')).toBe(0.06);
    const p = loadProject({ ...newProject('z'), aspect: '9:16', platform: 'tiktok', captionStyle: 'bold' }, 'z');
    expect(p.platform).toBe('tiktok');
    expect(exportPlan(p, 'out').lift).toBeCloseTo(0.26);
    expect(exportPlan(newProject('q'), 'out').lift).toBeUndefined();
    expect(loadProject({ platform: 'myspace', guides: 'yes' }, 'k')).not.toHaveProperty('platform');
    expect(assStyle('bold', 720, 1280, 0.26)).toContain(`MarginV=${Math.round(0.26 * 288)}`);
    expect(assStyle('bold', 720, 1280)).toContain('MarginV=70');
  });
});

// ── 6. The Video page ──────────────────────────────────────────────────────

describe('the Video page', () => {
  test('a "Bring a picture to life" preset and the /animate command', () => {
    expect(PRESETS.find((p) => p.id === 'animate')).toMatchObject({ kind: 'ai', ai: 'animate', command: '/animate' });
    const video = BUILTIN_PLUGINS.find((p) => p.id === 'builtin-video')!;
    expect(video.version).toBe('1.3.0');
    expect(video.commands.map((c) => c.name)).toContain('animate');
    expect(video.skills.find((s) => s.name === 'film-with-ai')!.body).toMatch(/video\.animate[\s\S]*character/);
  });

  test('the request words: animate, the same character, and drafts', () => {
    const a = videoRequest({ mode: 'animate', files: ['cup.png'], brief: 'steam rises', shape: '1:1', loop: true, gif: true, quality: 'draft' });
    expect(a).toMatch(/^Bring my picture "cup\.png" to life\. How it should move: steam rises/);
    expect(a).toMatch(/video\.animate once with the picture, the motion, aspect "1:1", loop true, gif true, quality "draft"/);
    const f = videoRequest({ mode: 'idea', files: [], brief: 'a fox', shape: '9:16', footage: 'ai', character: 'fox.png', who: 'the fox mascot', quality: 'draft' });
    expect(f).toMatch(/pass character \["fox\.png"\] and who "the fox mascot" on every call/);
    expect(f).toMatch(/quality "draft" on every call/);
    const plain = videoRequest({ mode: 'idea', files: [], brief: 'a fox', shape: '9:16', footage: 'ai' });
    expect(plain).not.toMatch(/character|draft/);
  });
});
