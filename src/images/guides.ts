// Guided images (0.31): steer a picture with a pose, a depth map, a sketch or the outlines of a
// photo (ControlNet), paint rough colours where they should go, give areas of the picture their own
// prompt, and find faces and hands and redraw them in more detail.
//
// Pure arithmetic only (no DOM): shared with the core and tested in core/test/v031-guides.test.ts.
// The canvas work is in guideCanvas.ts, the finders (MediaPipe) in detect.ts, depth in depth.ts.

import type { ImageFamily } from '../models/imageProfiles';
import type { ImageToolId } from './tools';
import type { PcFacts } from './edit';

export type GuideKind = 'pose' | 'depth' | 'sketch' | 'edges';

export const GUIDE_KINDS: { id: GuideKind; label: string; hint: string }[] = [
  { id: 'pose', label: 'Pose', hint: 'Copy how a person stands from a photo, or pose a stick figure yourself.' },
  { id: 'depth', label: 'Depth', hint: 'Keep the shape of a scene: what is near and what is far.' },
  { id: 'sketch', label: 'Sketch', hint: 'Draw rough lines and Lotus paints a picture that follows them.' },
  { id: 'edges', label: 'Outlines', hint: 'Keep the outlines of a picture and change everything else.' },
];
export const guideLabel = (k: GuideKind) => GUIDE_KINDS.find((g) => g.id === k)!.label;

/** How closely the picture follows each kind of guide by default (sd.cpp's own default is 0.9). */
export const GUIDE_STRENGTH: Record<GuideKind, number> = { pose: 1, depth: 0.8, sketch: 0.85, edges: 0.75 };

/** SDXL's union guide model needs to be told what kind of picture it gets (sd-cli --control-type). */
export const UNION_TYPE: Record<GuideKind, string> = { pose: 'openpose', depth: 'depth', sketch: 'scribble', edges: 'canny' };

/**
 * Which guide model Lotus downloads for a kind of image model. SD 1.5 has one small model per kind;
 * SDXL has one bigger model for every kind. Z-Image works with a guide file the user adds; the other
 * families can't take guides in stable-diffusion.cpp yet (Colour Sketch works with all of them).
 */
export function guideToolFor(family: ImageFamily, kind: GuideKind): ImageToolId | null {
  if (family === 'sd15') return ({ pose: 'cn-sd15-pose', depth: 'cn-sd15-depth', sketch: 'cn-sd15-sketch', edges: 'cn-sd15-edges' } as const)[kind];
  if (family === 'sdxl') return 'cn-sdxl-union';
  return null;
}
export type GuideSupport = 'download' | 'own-file' | 'none';
export function guideSupport(family: ImageFamily): GuideSupport {
  if (family === 'sd15' || family === 'sdxl') return 'download';
  if (family === 'zimage') return 'own-file';
  return 'none';
}
export const NO_GUIDES = 'Guides work with SD 1.5, SDXL and Z-Image models. Pick one of those in the model menu, or use Colour Sketch, which works with every model.';
/** A guide model file a user added that is a union model (needs a kind), from its name. */
export const isUnionFile = (file: string) => /union|promax/i.test(file);

// ── stable-diffusion.cpp ───────────────────────────────────────────────────

/** This sd-cli takes a guide model and its picture (--control-net, --control-image). */
export const sdcppHasGuides = (help: string) => help.includes('--control-net') && help.includes('--control-image');
/** The switch that keeps the guide model in normal memory instead of on the graphics card. */
export function sdcppGuideCpu(help: string): string[] {
  if (help.includes('--control-net-cpu')) return ['--control-net-cpu'];
  if (/--backend\b/.test(help)) return ['--backend', 'controlnet=cpu'];
  return [];
}
/**
 * Whether the guide model should wait in normal memory. sd.cpp's auto-fit places it by itself; without
 * auto-fit, cards under 8 GB keep it off the graphics card (slower, but it fits). A PC without a
 * graphics card runs everything on the processor anyway.
 */
export function guideOnCpu(m: PcFacts | null, autoFit: boolean): boolean {
  if (autoFit || !m || m.gpu === 'none' || m.unified) return false;
  return m.vramGb > 0 && m.vramGb < 8;
}

/** Guide model sizes, for the note under the guide ("adds about 2.5 GB"). */
export function guideCostNote(family: ImageFamily, m: PcFacts | null): string | null {
  const gb = family === 'sdxl' ? 2.5 : family === 'sd15' ? 0.7 : 0;
  if (!gb) return null;
  if (!m || m.gpu === 'none') return `The guide model adds about ${gb} GB of memory. Without a graphics card every picture takes several minutes.`;
  if (!m.unified && m.vramGb > 0 && m.vramGb < (family === 'sdxl' ? 10 : 6)) return `The guide model adds about ${gb} GB. On this graphics card Lotus keeps part of it in normal memory, so pictures take a little longer.`;
  return null;
}

// ── Sizes ──────────────────────────────────────────────────────────────────

const r64 = (n: number) => Math.max(64, Math.round(n / 64) * 64);
/**
 * The picture size for a guide's shape at the model's own area (a tall pose makes a tall picture).
 * Both sides are multiples of 64.
 */
export function sizeForShape(w: number, h: number, base: number): { width: number; height: number } {
  const ratio = w > 0 && h > 0 ? Math.min(4, Math.max(0.25, w / h)) : 1;
  return { width: r64(Math.sqrt(base * base * ratio)), height: r64(Math.sqrt((base * base) / ratio)) };
}

// ── Pose: the OpenPose stick figure the pose guides were trained on ──────

export interface Pt { x: number; y: number }
/** 18 points, 0..1 across and down; null where a point isn't visible. */
export type Skeleton = (Pt | null)[];
export const POSE_POINTS = ['Nose', 'Neck', 'Right shoulder', 'Right elbow', 'Right wrist', 'Left shoulder', 'Left elbow', 'Left wrist',
  'Right hip', 'Right knee', 'Right ankle', 'Left hip', 'Left knee', 'Left ankle', 'Right eye', 'Left eye', 'Right ear', 'Left ear'];
/** Bones, as pairs of points. */
export const POSE_LIMBS: [number, number][] = [[1, 2], [1, 5], [2, 3], [3, 4], [5, 6], [6, 7], [1, 8], [8, 9], [9, 10], [1, 11], [11, 12], [12, 13], [1, 0], [0, 14], [14, 16], [0, 15], [15, 17]];
/** OpenPose's colours, one per point and bone in that order. */
export const POSE_COLOURS = ['#ff0000', '#ff5500', '#ffaa00', '#ffff00', '#aaff00', '#55ff00', '#00ff00', '#00ff55', '#00ffaa', '#00ffff', '#00aaff', '#0055ff', '#0000ff', '#5500ff', '#aa00ff', '#ff00ff', '#ff00aa', '#ff0055'];

/**
 * MediaPipe's 33 body points → the 18 OpenPose points. MediaPipe says "left" for the person's left,
 * like OpenPose; the neck is between the shoulders. Points it isn't sure about are left out.
 */
export function fromMediaPipe(lm: { x: number; y: number; visibility?: number }[], minVisible = 0.35): Skeleton {
  const at = (i: number): Pt | null => {
    const p = lm[i];
    if (!p || !(p.visibility === undefined || p.visibility >= minVisible)) return null;
    if (p.x < -0.05 || p.x > 1.05 || p.y < -0.05 || p.y > 1.05) return null;
    return { x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) };
  };
  const ls = at(11), rs = at(12);
  const neck = ls && rs ? { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 } : null;
  return [at(0), neck, rs, at(14), at(16), ls, at(13), at(15), at(24), at(26), at(28), at(23), at(25), at(27), at(5), at(2), at(8), at(7)];
}

const P = (x: number, y: number): Pt => ({ x, y });
/** Starting poses for the pose maker, for a 2:3 (tall) picture. */
export const POSE_PRESETS: { id: string; label: string; pose: Skeleton }[] = [
  { id: 'stand', label: 'Standing', pose: [P(0.5, 0.14), P(0.5, 0.24), P(0.41, 0.25), P(0.38, 0.39), P(0.37, 0.52), P(0.59, 0.25), P(0.62, 0.39), P(0.63, 0.52), P(0.45, 0.52), P(0.45, 0.7), P(0.45, 0.88), P(0.55, 0.52), P(0.55, 0.7), P(0.55, 0.88), P(0.48, 0.12), P(0.52, 0.12), P(0.46, 0.13), P(0.54, 0.13)] },
  { id: 'arms-up', label: 'Arms up', pose: [P(0.5, 0.2), P(0.5, 0.3), P(0.41, 0.31), P(0.35, 0.19), P(0.33, 0.06), P(0.59, 0.31), P(0.65, 0.19), P(0.67, 0.06), P(0.45, 0.57), P(0.44, 0.74), P(0.43, 0.9), P(0.55, 0.57), P(0.56, 0.74), P(0.57, 0.9), P(0.48, 0.18), P(0.52, 0.18), P(0.46, 0.19), P(0.54, 0.19)] },
  { id: 'walk', label: 'Walking', pose: [P(0.52, 0.14), P(0.5, 0.24), P(0.42, 0.25), P(0.36, 0.37), P(0.34, 0.49), P(0.58, 0.25), P(0.63, 0.37), P(0.67, 0.48), P(0.46, 0.52), P(0.38, 0.69), P(0.32, 0.86), P(0.54, 0.52), P(0.58, 0.7), P(0.62, 0.88), P(0.5, 0.12), P(0.54, 0.12), P(0.48, 0.13), P(0.56, 0.13)] },
  { id: 'sit', label: 'Sitting', pose: [P(0.48, 0.2), P(0.48, 0.3), P(0.39, 0.31), P(0.37, 0.45), P(0.45, 0.55), P(0.57, 0.31), P(0.59, 0.45), P(0.55, 0.56), P(0.43, 0.58), P(0.62, 0.6), P(0.62, 0.84), P(0.53, 0.58), P(0.7, 0.6), P(0.7, 0.84), P(0.46, 0.18), P(0.5, 0.18), P(0.44, 0.19), P(0.52, 0.19)] },
  { id: 'wave', label: 'Waving', pose: [P(0.5, 0.14), P(0.5, 0.24), P(0.41, 0.25), P(0.38, 0.39), P(0.37, 0.52), P(0.59, 0.25), P(0.68, 0.17), P(0.7, 0.05), P(0.45, 0.52), P(0.45, 0.7), P(0.45, 0.88), P(0.55, 0.52), P(0.55, 0.7), P(0.55, 0.88), P(0.48, 0.12), P(0.52, 0.12), P(0.46, 0.13), P(0.54, 0.13)] },
];

/** What to draw for some people's poses on a w×h black picture: coloured bones, then coloured dots. */
export function poseDrawing(people: Skeleton[], w: number, h: number): { lines: { a: Pt; b: Pt; colour: string }[]; dots: { at: Pt; colour: string }[]; width: number; radius: number } {
  const s = Math.max(w, h) / 512;
  const px = (p: Pt): Pt => ({ x: p.x * w, y: p.y * h });
  const lines: { a: Pt; b: Pt; colour: string }[] = [];
  const dots: { at: Pt; colour: string }[] = [];
  for (const sk of people) {
    POSE_LIMBS.forEach(([i, j], k) => { const a = sk[i], b = sk[j]; if (a && b) lines.push({ a: px(a), b: px(b), colour: POSE_COLOURS[k] }); });
    sk.forEach((p, i) => { if (p) dots.push({ at: px(p), colour: POSE_COLOURS[i] }); });
  }
  return { lines, dots, width: Math.max(2, Math.round(4 * s)), radius: Math.max(2, Math.round(4 * s)) };
}
export const posePoints = (people: Skeleton[]) => people.reduce((n, sk) => n + sk.filter(Boolean).length, 0);

// ── Fixing faces and hands, and areas with their own prompt ──────────────

export interface Box { x: number; y: number; w: number; h: number }
export type FixPart = 'face' | 'hand';

export const FIX: Record<FixPart, { pad: number; strength: number; prompt: string; negative: string; max: number }> = {
  face: { pad: 0.55, strength: 0.4, prompt: 'detailed face, natural skin, clear eyes, sharp focus', negative: 'blurry, deformed face, extra eyes', max: 6 },
  hand: { pad: 0.45, strength: 0.5, prompt: 'a detailed hand, five fingers, natural pose, sharp focus', negative: 'extra fingers, missing fingers, fused fingers, deformed hand', max: 4 },
};

const area = (b: Box) => Math.max(0, b.w) * Math.max(0, b.h);
function overlap(a: Box, b: Box): number {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}
/** Boxes that cover the same thing (a face found twice, two boxes on one hand) become one. */
export function mergeBoxes(boxes: Box[], minShare = 0.3): Box[] {
  const out: Box[] = [];
  for (const b of [...boxes].filter((x) => area(x) > 0).sort((p, q) => area(q) - area(p))) {
    const hit = out.findIndex((o) => overlap(o, b) / Math.min(area(o), area(b)) >= minShare);
    if (hit < 0) { out.push({ ...b }); continue; }
    const o = out[hit];
    const x = Math.min(o.x, b.x), y = Math.min(o.y, b.y);
    out[hit] = { x, y, w: Math.max(o.x + o.w, b.x + b.w) - x, h: Math.max(o.y + o.h, b.y + b.h) - y };
  }
  return out;
}

/** The box around some points (a hand's 21 points), in pixels. */
export function boxAround(points: Pt[], w: number, h: number): Box | null {
  if (!points.length) return null;
  const xs = points.map((p) => p.x * w), ys = points.map((p) => p.y * h);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export interface Region {
  /** The square (or, for areas, the rectangle) cut out of the picture, in pixels. */
  x: number; y: number; w: number; h: number;
  /** The size it is redrawn at (bigger than the cut-out for small faces, so there is room for detail). */
  workW: number; workH: number;
}

/** The size a cut-out is redrawn at: about the model's own size, never much smaller, multiples of 64. */
export function workSize(w: number, h: number, base: number): { workW: number; workH: number } {
  const ratio = w / Math.max(1, h);
  const target = Math.min(base, Math.max(512, Math.max(w, h) * 2));
  const long = r64(target), short = r64(target * Math.min(ratio, 1 / ratio));
  return ratio >= 1 ? { workW: long, workH: short } : { workW: short, workH: long };
}

/**
 * Where to redraw each face or hand: the box grown by `pad` (hair and chin, the wrist), made square,
 * kept inside the picture. Tiny finds (noise) are dropped, overlapping ones merged, the biggest first,
 * at most FIX[part].max of them.
 */
export function fixRegions(boxes: Box[], imgW: number, imgH: number, part: FixPart, base: number): Region[] {
  const f = FIX[part];
  const min = Math.max(12, Math.min(imgW, imgH) * 0.02);
  const merged = mergeBoxes(boxes.filter((b) => b.w >= min && b.h >= min));
  return merged.slice(0, f.max).map((b) => {
    const side = Math.min(Math.max(b.w, b.h) * (1 + f.pad * 2), imgW, imgH);
    const s = Math.max(32, Math.round(side));
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const x = Math.round(Math.min(Math.max(0, cx - s / 2), imgW - s));
    const y = Math.round(Math.min(Math.max(0, cy - s / 2), imgH - s));
    return { x: Math.max(0, x), y: Math.max(0, y), w: Math.min(s, imgW), h: Math.min(s, imgH), ...workSize(s, s, base) };
  });
}

/** An area with its own prompt, drawn as a box on the picture (0..1 across and down). */
export interface AreaBox { id: string; x: number; y: number; w: number; h: number; prompt: string }
export const AREA_STRENGTH = 0.7;
export const MAX_AREAS = 6;

/** Areas in pixels, a little bigger than drawn so their edges blend; empty ones are skipped. */
export function areaRegions(areas: AreaBox[], imgW: number, imgH: number, base: number): (Region & { prompt: string })[] {
  return areas.filter((a) => a.prompt.trim() && a.w > 0.02 && a.h > 0.02).slice(0, MAX_AREAS).map((a) => {
    const grow = 0.06;
    const x0 = Math.max(0, (a.x - a.w * grow) * imgW), y0 = Math.max(0, (a.y - a.h * grow) * imgH);
    const x1 = Math.min(imgW, (a.x + a.w * (1 + grow)) * imgW), y1 = Math.min(imgH, (a.y + a.h * (1 + grow)) * imgH);
    const w = Math.round(x1 - x0), h = Math.round(y1 - y0);
    return { x: Math.round(x0), y: Math.round(y0), w, h, prompt: a.prompt.trim(), ...workSize(w, h, base) };
  });
}

/** The first picture's prompt: the main one with each area's words added, so the scene has room for them. */
export function areasPrompt(main: string, areas: AreaBox[]): string {
  const seen = new Set<string>();
  const parts = [main, ...areas.map((a) => a.prompt)].map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && (seen.add(s.toLowerCase()), true));
  return parts.join(', ');
}
/** One area's prompt for its redraw: its own words first, then the main prompt's style. */
export const areaPrompt = (main: string, own: string) => (main.trim() ? `${own.trim()}, ${main.trim()}` : own.trim());

// ── Outlines and depth, from raw pixels ─────────────────────────────────

/**
 * White outlines on black from a grey picture (Sobel edges after a light blur). The threshold is
 * picked so about `share` of the picture becomes lines, which works for dark and bright photos alike.
 */
export function edgesFromGray(gray: Uint8Array | Uint8ClampedArray, w: number, h: number, share = 0.1): Uint8Array {
  const blur = new Float32Array(w * h);
  const k = [1, 2, 1];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const wt = k[dx + 1] * k[dy + 1];
      s += gray[yy * w + xx] * wt; n += wt;
    }
    blur[y * w + x] = s / n;
  }
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = (dx: number, dy: number) => blur[(y + dy) * w + (x + dx)];
    const gx = -p(-1, -1) - 2 * p(-1, 0) - p(-1, 1) + p(1, -1) + 2 * p(1, 0) + p(1, 1);
    const gy = -p(-1, -1) - 2 * p(0, -1) - p(1, -1) + p(-1, 1) + 2 * p(0, 1) + p(1, 1);
    mag[y * w + x] = Math.hypot(gx, gy);
  }
  // The magnitude above which `share` of the pixels lie (from a 256-bin histogram).
  let max = 0;
  for (let i = 0; i < mag.length; i++) if (mag[i] > max) max = mag[i];
  const out = new Uint8Array(w * h);
  if (max < 1) return out;
  const bins = new Uint32Array(256);
  for (let i = 0; i < mag.length; i++) bins[Math.min(255, Math.floor((mag[i] / max) * 255))]++;
  const want = Math.max(1, Math.round(mag.length * Math.min(0.5, Math.max(0.01, share))));
  let acc = 0, cut = 255;
  for (; cut > 0; cut--) { acc += bins[cut]; if (acc >= want) break; }
  const t = (cut / 255) * max;
  for (let i = 0; i < mag.length; i++) out[i] = mag[i] >= t && mag[i] > 0 ? 255 : 0;
  return out;
}

/** A depth reader's raw numbers → grey levels, near = white and far = black (what depth guides expect). */
export function depthToGray(raw: ArrayLike<number>): Uint8Array {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < raw.length; i++) { const v = raw[i]; if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
  const out = new Uint8Array(raw.length);
  const span = hi - lo;
  if (!(span > 1e-9)) return out;
  for (let i = 0; i < raw.length; i++) out[i] = Number.isFinite(raw[i]) ? Math.round(((raw[i] - lo) / span) * 255) : 0;
  return out;
}

/** A drawn sketch is dark lines on a light page; sketch guides want light lines on black. Is it dark-on-light? */
export function looksDarkOnLight(gray: ArrayLike<number>): boolean {
  let s = 0;
  for (let i = 0; i < gray.length; i++) s += gray[i];
  return gray.length > 0 && s / gray.length > 127;
}

/** Colour Sketch: how much of the rough colours to keep. Low = follow them closely, high = only the layout. */
export const SKETCH_STRENGTH = 0.8;
