// The image tools' arithmetic (0.30), kept apart from React and the canvas so the core's tests can
// check it: how far a picture can be extended, how big a grid or a sharper big image can get on
// this computer, the strength of each refining round, and the gallery's search.

import type { GeneratedImage } from '../types/lotus';

/** What the Images page knows about this computer (core machine_info). */
export interface PcFacts { gpu: string; vramGb: number; unified: boolean }

/** Graphics memory that counts for pictures: a Mac shares its memory with everything else, so half of it. */
const usableGb = (m: PcFacts | null | undefined) => (!m || m.gpu === 'none' ? 0 : m.unified ? m.vramGb / 2 : m.vramGb);

/**
 * The biggest picture (in megapixels) worth making on this computer, for extending, sharper big
 * images and upscaling with a redraw. Bigger pictures need more graphics memory; without a graphics
 * card everything runs on the processor, where 1 megapixel already takes minutes.
 */
export function maxMegapixels(m: PcFacts | null | undefined): number {
  const g = usableGb(m);
  if (g <= 0) return 1;
  if (g < 8) return 1.5;
  if (g < 12) return 2.5;
  if (g < 24) return 4;
  return 6;
}

/** How many pictures a settings grid may have here (smaller cards get smaller grids). */
export function gridLimit(m: PcFacts | null | undefined): number {
  const g = usableGb(m);
  if (g <= 0) return 4;
  if (g < 8) return 6;
  if (g < 12) return 9;
  return 16;
}

/** A plain warning before a slow job on a computer without a graphics card, or null. */
export function slowNote(m: PcFacts | null | undefined, what: string): string | null {
  if (m && m.gpu === 'none') return `This computer has no graphics card, so ${what} runs on the processor and can take several minutes.`;
  return null;
}

const up64 = (n: number) => Math.ceil(n / 64) * 64;

export interface Sides { left: number; top: number; right: number; bottom: number }

/**
 * Extending the canvas outward by any share of each side (0.3 = 30% of the width or height). The new
 * size is rounded up to a multiple of 64 (what the image models need); the extra pixels go to a side
 * that is being extended. Returns the padding in pixels and the new size.
 */
export function extendPlan(w: number, h: number, share: Sides): { pad: Sides; width: number; height: number } {
  const c = (v: number) => Math.max(0, Math.min(2, Number.isFinite(v) ? v : 0));
  const pad: Sides = { left: Math.round(w * c(share.left)), right: Math.round(w * c(share.right)), top: Math.round(h * c(share.top)), bottom: Math.round(h * c(share.bottom)) };
  const fix = (size: number, a: 'left' | 'top', b: 'right' | 'bottom') => {
    const raw = size + pad[a] + pad[b];
    if (!pad[a] && !pad[b]) return raw;
    const extra = up64(raw) - raw;
    if (pad[b]) pad[b] += extra; else pad[a] += extra;
    return raw + extra;
  };
  const width = fix(w, 'left', 'right');
  const height = fix(h, 'top', 'bottom');
  return { pad, width, height };
}

/** True when nothing is being added. */
export const noSides = (s: Sides) => !(s.left > 0 || s.top > 0 || s.right > 0 || s.bottom > 0);

/**
 * A sharper big picture (Hires fix): make it at the model's size, enlarge it, then redraw the details
 * at the bigger size. The scale is lowered until the result fits this computer.
 */
export function hiresPlan(w: number, h: number, scale: number, m: PcFacts | null | undefined): { width: number; height: number; scale: number; lowered: boolean } {
  const limit = maxMegapixels(m) * 1024 * 1024;
  let s = Math.max(1, Math.min(4, scale));
  const want = s;
  while (s > 1.05 && up64(w * s) * up64(h * s) > limit) s = Math.round((s - 0.25) * 100) / 100;
  if (up64(w * s) * up64(h * s) > limit) s = 1;
  return { width: up64(w * s), height: up64(h * s), scale: s, lowered: s < want };
}

/**
 * Refining in rounds (loopback): each round starts from the last result and changes a little more.
 * Strength stays between 5% and 95%, so a round never throws the picture away.
 */
export function loopbackPlan(rounds: number, start: number, grow: number): number[] {
  const n = Math.max(1, Math.min(12, Math.round(rounds)));
  return Array.from({ length: n }, (_, i) => Math.round(Math.max(0.05, Math.min(0.95, start + grow * i)) * 100) / 100);
}

/** A picture's new size after upscaling, or why it can't be done. */
export function upscalePlan(w: number, h: number, factor: number): { ok: true; width: number; height: number } | { ok: false; why: string } {
  const width = Math.round(w * factor), height = Math.round(h * factor);
  if (width > 16384 || height > 16384 || width * height > 100e6) return { ok: false, why: `That would be ${width}×${height}, too big to save. Try ×2, or upscale a smaller picture.` };
  return { ok: true, width, height };
}

// ── Compare settings in a grid ─────────────────────────────────────────────
export type GridAxis = 'steps' | 'cfg' | 'seed' | 'sampler' | 'scheduler' | 'denoise';
export const GRID_AXES: { id: GridAxis; label: string; example: string }[] = [
  { id: 'steps', label: 'Steps', example: '10, 20, 30' },
  { id: 'cfg', label: 'Guidance', example: '3, 5, 7' },
  { id: 'seed', label: 'Seed', example: '1, 2, 3' },
  { id: 'sampler', label: 'Sampler', example: 'euler, euler_ancestral, dpmpp_2m' },
  { id: 'scheduler', label: 'Scheduler', example: 'normal, karras' },
  { id: 'denoise', label: 'Start-picture strength', example: '0.3, 0.5, 0.7' },
];

/** Reads "10, 20, 30" for one setting. Numbers are checked against the setting's range. */
export function parseAxis(axis: GridAxis, text: string): { values: (number | string)[] } | { error: string } {
  const parts = text.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
  const label = GRID_AXES.find((a) => a.id === axis)!.label;
  if (!parts.length) return { error: `Type some values for ${label}, like ${GRID_AXES.find((a) => a.id === axis)!.example}.` };
  if (parts.length > 8) return { error: `Up to 8 values for ${label}.` };
  if (axis === 'sampler' || axis === 'scheduler') return { values: [...new Set(parts)] };
  const range: Record<string, [number, number, boolean]> = { steps: [1, 150, true], cfg: [0, 30, false], seed: [0, 2 ** 31 - 1, true], denoise: [0.05, 1, false] };
  const [lo, hi, whole] = range[axis];
  const out: number[] = [];
  for (const p of parts) {
    const v = Number(p.replace('%', '')) / (p.endsWith('%') ? 100 : 1);
    if (!Number.isFinite(v) || v < lo || v > hi || (whole && !Number.isInteger(v))) return { error: `${label}: “${p}” isn't a ${whole ? 'whole number' : 'number'} from ${lo} to ${hi}.` };
    if (!out.includes(v)) out.push(v);
  }
  return { values: out };
}

export interface GridCell { x: number; y: number; patch: Partial<Record<GridAxis, number | string>> }

/** Every combination of two settings, row by row; refused when it is more than this computer should make. */
export function gridPlan(xAxis: GridAxis, xs: (number | string)[], yAxis: GridAxis | null, ys: (number | string)[], limit: number): { cells: GridCell[] } | { error: string } {
  if (yAxis && yAxis === xAxis) return { error: 'Pick two different settings to compare.' };
  const rows = yAxis ? ys : [undefined];
  const n = xs.length * rows.length;
  if (n > limit) return { error: `That is ${n} pictures; this computer can make up to ${limit} in one grid. Use fewer values.` };
  const cells: GridCell[] = [];
  rows.forEach((yv, y) => xs.forEach((xv, x) => cells.push({ x, y, patch: { [xAxis]: xv, ...(yAxis && yv !== undefined ? { [yAxis]: yv } : {}) } })));
  return { cells };
}

/** A grid value as a label ("Guidance 5", "Strength 50%"). */
export function axisLabel(axis: GridAxis, v: number | string): string {
  if (axis === 'denoise') return `Strength ${Math.round(Number(v) * 100)}%`;
  return `${GRID_AXES.find((a) => a.id === axis)!.label} ${v}`;
}

// ── Gallery ─────────────────────────────────────────────────────────────────
export interface GalleryItem { sessionId: string; index: number; image: GeneratedImage }
export interface GallerySession { id: string; versions: GeneratedImage[] }
export interface GalleryFilter { q?: string; model?: string; favourites?: boolean }

/** Every picture in every generation, newest generation first. */
export const galleryItems = (sessions: GallerySession[]): GalleryItem[] =>
  sessions.flatMap((s) => s.versions.map((image, index) => ({ sessionId: s.id, index, image })));

/** Search by words of the prompt (all must appear), filter by model and favourites. */
export function filterGallery(items: GalleryItem[], f: GalleryFilter): GalleryItem[] {
  const words = (f.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(({ image }) => {
    if (f.favourites && !image.favourite) return false;
    if (f.model && image.checkpoint !== f.model) return false;
    const text = `${image.prompt} ${image.negativePrompt ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The models used across the gallery, most used first, for the filter. */
export function galleryModels(items: GalleryItem[]): { model: string; count: number }[] {
  const n = new Map<string, number>();
  for (const { image } of items) if (image.checkpoint) n.set(image.checkpoint, (n.get(image.checkpoint) ?? 0) + 1);
  return [...n].map(([model, count]) => ({ model, count })).sort((a, b) => b.count - a.count || a.model.localeCompare(b.model));
}
