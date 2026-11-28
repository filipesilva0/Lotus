// Picture work done in the app itself with a canvas (0.30): plain resizing, preparing a picture and
// its mask to extend the canvas, the black-and-white mask for painting over, and the labelled grid.

import type { CSSProperties } from 'react';
import type { Sides } from './edit';

export async function loadBitmap(src: Blob): Promise<ImageBitmap> {
  return createImageBitmap(src);
}

const canvas = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
};

export const toPng = (c: HTMLCanvasElement): Promise<Blob> =>
  new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('The picture could not be made.'))), 'image/png'));

/** A smooth resize. Shrinking more than half goes in halves, which keeps fine lines from breaking up. */
export async function resizeBlob(src: Blob, w: number, h: number): Promise<Blob> {
  const bmp = await loadBitmap(src);
  let cur: CanvasImageSource = bmp, cw = bmp.width, ch = bmp.height;
  while (cw / 2 >= w && ch / 2 >= h) {
    const half = canvas(cw / 2, ch / 2);
    const x = half.getContext('2d')!; x.imageSmoothingQuality = 'high'; x.drawImage(cur, 0, 0, half.width, half.height);
    cur = half; cw = half.width; ch = half.height;
  }
  const out = canvas(w, h);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, out.width, out.height);
  bmp.close();
  return toPng(out);
}

/**
 * Extending the canvas: the picture in its new place on a blurred, stretched copy of itself (so the
 * new area starts with the right colours), and a mask that is white where new things are drawn.
 * The mask reaches a little into the old picture, so the join is redrawn too and doesn't show.
 */
export async function extendCanvas(src: Blob, pad: Sides, width: number, height: number): Promise<{ image: Blob; mask: Blob }> {
  const bmp = await loadBitmap(src);
  const img = canvas(width, height);
  const ctx = img.getContext('2d')!;
  ctx.filter = 'blur(28px)';
  ctx.drawImage(bmp, -24, -24, width + 48, height + 48);
  ctx.filter = 'none';
  ctx.drawImage(bmp, pad.left, pad.top);
  const mask = canvas(width, height);
  const m = mask.getContext('2d')!;
  m.fillStyle = '#fff'; m.fillRect(0, 0, width, height);
  const feather = Math.max(8, Math.round(Math.min(bmp.width, bmp.height) * 0.03));
  m.filter = `blur(${Math.round(feather / 2)}px)`;
  m.fillStyle = '#000';
  // Sides that don't grow keep their edge exactly (no blur reaching past the picture's border).
  const inset = (on: boolean) => (on ? feather : -feather * 2);
  m.fillRect(pad.left + inset(pad.left > 0), pad.top + inset(pad.top > 0),
    bmp.width - inset(pad.left > 0) - inset(pad.right > 0), bmp.height - inset(pad.top > 0) - inset(pad.bottom > 0));
  bmp.close();
  return { image: await toPng(img), mask: await toPng(mask) };
}

/** The painted strokes as a mask: white where painted (redraw), black elsewhere (keep), edges softened. */
export async function strokesToMask(strokes: HTMLCanvasElement): Promise<Blob> {
  const w = strokes.width, h = strokes.height;
  const white = canvas(w, h);
  const wc = white.getContext('2d')!;
  wc.drawImage(strokes, 0, 0);
  wc.globalCompositeOperation = 'source-in';
  wc.fillStyle = '#fff'; wc.fillRect(0, 0, w, h);
  const out = canvas(w, h);
  const o = out.getContext('2d')!;
  o.fillStyle = '#000'; o.fillRect(0, 0, w, h);
  o.filter = `blur(${Math.max(2, Math.round(Math.min(w, h) / 200))}px)`;
  o.drawImage(white, 0, 0);
  return toPng(out);
}

/** Pictures in rows and columns with the settings written along the top and the left side. */
export async function composeGrid(rows: Blob[][], xLabels: string[], yLabels: string[]): Promise<Blob> {
  const bitmaps = await Promise.all(rows.map((r) => Promise.all(r.map(loadBitmap))));
  const first = bitmaps[0][0];
  const scale = Math.min(1, 512 / Math.max(first.width, first.height));
  const cw = Math.round(first.width * scale), ch = Math.round(first.height * scale);
  const font = Math.max(14, Math.round(cw / 22));
  const top = Math.round(font * 2.4), left = yLabels.some(Boolean) ? Math.round(Math.max(font * 7, cw * 0.32)) : 0;
  const gap = 6;
  const cols = Math.max(...bitmaps.map((r) => r.length));
  const out = canvas(left + cols * (cw + gap) + gap, top + bitmaps.length * (ch + gap) + gap);
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height);
  ctx.fillStyle = '#111'; ctx.font = `600 ${font}px system-ui, sans-serif`; ctx.textBaseline = 'middle';
  xLabels.forEach((t, i) => { ctx.textAlign = 'center'; ctx.fillText(t, left + gap + i * (cw + gap) + cw / 2, top / 2, cw - 8); });
  bitmaps.forEach((r, y) => {
    if (yLabels[y]) { ctx.textAlign = 'right'; ctx.fillText(yLabels[y], left - 10, top + gap + y * (ch + gap) + ch / 2, left - 16); }
    r.forEach((b, x) => { ctx.drawImage(b, left + gap + x * (cw + gap), top + gap + y * (ch + gap), cw, ch); b.close(); });
  });
  return toPng(out);
}

/** A light checkerboard behind see-through pictures (background removed). */
export const CHECKER: CSSProperties = {
  backgroundColor: '#fff',
  backgroundImage: 'linear-gradient(45deg,#d9d9de 25%,transparent 25%),linear-gradient(-45deg,#d9d9de 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#d9d9de 75%),linear-gradient(-45deg,transparent 75%,#d9d9de 75%)',
  backgroundSize: '20px 20px', backgroundPosition: '0 0,0 10px,10px -10px,-10px 0',
};
