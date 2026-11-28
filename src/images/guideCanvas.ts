// Canvas work for guided images (0.31): drawing a pose as the stick figure guides expect, outlines
// from a photo, fitting a guide to the picture's size, and cutting out and pasting back a face, a
// hand or an area with soft edges. The arithmetic is in guides.ts.

import { loadBitmap, toPng } from './canvas';
import { edgesFromGray, looksDarkOnLight, poseDrawing, type Region, type Skeleton } from './guides';

const canvas = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
};

export async function sizeOfBlob(b: Blob): Promise<{ w: number; h: number }> {
  const bmp = await loadBitmap(b);
  const r = { w: bmp.width, h: bmp.height };
  bmp.close();
  return r;
}

/** Draws the stick figures on black, in OpenPose's colours. */
export function drawPoseOn(ctx: CanvasRenderingContext2D, people: Skeleton[], w: number, h: number) {
  const d = poseDrawing(people, w, h);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
  ctx.lineCap = 'round';
  ctx.lineWidth = d.width * 2;
  ctx.globalAlpha = 0.7;
  for (const l of d.lines) { ctx.strokeStyle = l.colour; ctx.beginPath(); ctx.moveTo(l.a.x, l.a.y); ctx.lineTo(l.b.x, l.b.y); ctx.stroke(); }
  ctx.globalAlpha = 1;
  for (const p of d.dots) { ctx.fillStyle = p.colour; ctx.beginPath(); ctx.arc(p.at.x, p.at.y, d.radius, 0, Math.PI * 2); ctx.fill(); }
}
export function poseImage(people: Skeleton[], w: number, h: number): Promise<Blob> {
  const c = canvas(w, h);
  drawPoseOn(c.getContext('2d')!, people, c.width, c.height);
  return toPng(c);
}

function grayOf(ctx: CanvasRenderingContext2D, w: number, h: number): Uint8Array {
  const px = ctx.getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = Math.round(px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114);
  return g;
}
function fromGray(g: Uint8Array, w: number, h: number): HTMLCanvasElement {
  const c = canvas(w, h);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < g.length; i++) { img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = g[i]; img.data[i * 4 + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** White outlines on black from a picture. Big pictures are worked on at up to 1024 px. */
export async function outlinesOf(src: Blob, detail = 0.1): Promise<Blob> {
  const bmp = await loadBitmap(src);
  const s = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const w = Math.max(8, Math.round(bmp.width * s)), h = Math.max(8, Math.round(bmp.height * s));
  const c = canvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return toPng(fromGray(edgesFromGray(grayOf(ctx, w, h), w, h, detail), w, h));
}

/**
 * A drawn sketch as sketch guides want it: light lines on black. A sketch drawn dark on a light page
 * (or a scanned drawing) is turned round; see-through parts count as page.
 */
export async function sketchGuide(src: Blob): Promise<Blob> {
  const bmp = await loadBitmap(src);
  const c = canvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const g = grayOf(ctx, c.width, c.height);
  if (looksDarkOnLight(g)) for (let i = 0; i < g.length; i++) g[i] = 255 - g[i];
  return toPng(fromGray(g, c.width, c.height));
}

/** A grey depth map (0..255 per pixel at w×h) as a picture the size of the original. */
export async function grayImage(g: Uint8Array, w: number, h: number, outW: number, outH: number): Promise<Blob> {
  const small = fromGray(g, w, h);
  const c = canvas(outW, outH);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, c.width, c.height);
  return toPng(c);
}

/** A guide fitted to exactly w×h: centred and cut to fill (the shapes match when the size came from the guide). */
export async function fitGuide(src: Blob, w: number, h: number): Promise<Blob> {
  const bmp = await loadBitmap(src);
  const c = canvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
  const s = Math.max(w / bmp.width, h / bmp.height);
  const dw = bmp.width * s, dh = bmp.height * s;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, (w - dw) / 2, (h - dh) / 2, dw, dh);
  bmp.close();
  return toPng(c);
}

/** A part of the picture, enlarged (or shrunk) to the size it is redrawn at. */
export async function cutOut(src: Blob, r: Region): Promise<Blob> {
  const bmp = await loadBitmap(src);
  const c = canvas(r.workW, r.workH);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  bmp.close();
  return toPng(c);
}

/**
 * The redrawn part pasted back with soft edges: a soft oval for faces and hands (round things), a
 * soft rectangle for areas. Only the middle is pasted fully, so the join never shows.
 */
export async function pasteBack(src: Blob, patch: Blob, r: Region, shape: 'oval' | 'box' = 'oval'): Promise<Blob> {
  const [base, part] = await Promise.all([loadBitmap(src), loadBitmap(patch)]);
  const out = canvas(base.width, base.height);
  const ctx = out.getContext('2d')!;
  ctx.drawImage(base, 0, 0);
  const piece = canvas(r.w, r.h);
  const p = piece.getContext('2d')!;
  p.imageSmoothingQuality = 'high';
  p.drawImage(part, 0, 0, r.w, r.h);
  // The soft mask: drawn with a blur, then used to keep only the middle of the redrawn piece.
  const mask = canvas(r.w, r.h);
  const m = mask.getContext('2d')!;
  const feather = Math.max(4, Math.round(Math.min(r.w, r.h) * 0.08));
  m.filter = `blur(${feather}px)`;
  m.fillStyle = '#fff';
  if (shape === 'oval') { m.beginPath(); m.ellipse(r.w / 2, r.h / 2, Math.max(1, r.w / 2 - feather * 1.5), Math.max(1, r.h / 2 - feather * 1.5), 0, 0, Math.PI * 2); m.fill(); }
  else m.fillRect(feather * 1.5, feather * 1.5, Math.max(1, r.w - feather * 3), Math.max(1, r.h - feather * 3));
  p.globalCompositeOperation = 'destination-in';
  p.drawImage(mask, 0, 0);
  ctx.drawImage(piece, r.x, r.y);
  base.close(); part.close();
  return toPng(out);
}

/** A blank page to draw on (white for sketches, mid grey for colour sketches) at the picture's shape. */
export function blankPage(w: number, h: number, colour: string): Promise<Blob> {
  const c = canvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = colour; ctx.fillRect(0, 0, c.width, c.height);
  return toPng(c);
}
