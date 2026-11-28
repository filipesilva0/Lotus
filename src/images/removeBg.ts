// One-click background removal (0.30) with BiRefNet (MIT), run inside the app by ONNX Runtime Web
// (MIT). It uses the graphics card through WebGPU when the computer has one, and the processor
// otherwise (slower, but it works on every PC). The model is downloaded once by the core into
// Lotus Studio/Models/image/tools and read from there.

import { coreFetch, onCoreEvent, rpc } from '../lib/core';
import { loadBitmap, toPng } from './canvas';

type Ort = typeof import('onnxruntime-web');
type Session = import('onnxruntime-web').InferenceSession;

const SIZE = 1024;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
let session: Promise<{ ort: Ort; s: Session; device: 'gpu' | 'cpu' }> | null = null;

async function open(onNote: (text: string) => void, signal: AbortSignal): Promise<{ ort: Ort; s: Session; device: 'gpu' | 'cpu' }> {
  const genId = `bg${Date.now().toString(36)}`;
  const off = onCoreEvent((e) => {
    if (e.type === 'image-tool' && e.genId === genId && e.total) onNote(`Downloading the background remover (once): ${Math.round((e.done / e.total) * 100)}%`);
  });
  const stop = () => void rpc('image_cancel', { genId }).catch(() => undefined);
  signal.addEventListener('abort', stop, { once: true });
  try { await rpc('image_tool_ensure', { id: 'birefnet', genId }); }
  finally { off(); signal.removeEventListener('abort', stop); }
  onNote('Loading the background remover…');
  const bytes = new Uint8Array(await (await coreFetch('/v1/image-tool/birefnet')).arrayBuffer());
  const ort = (await import('onnxruntime-web/webgpu')) as unknown as Ort;
  ort.env.wasm.numThreads = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1));
  const gpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  if (gpu) {
    try { return { ort, s: await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] }), device: 'gpu' }; }
    catch { /* no usable WebGPU adapter: the processor instead */ }
  }
  return { ort, s: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }), device: 'cpu' };
}

/** A copy of the picture with the background made see-through (a PNG with transparency). */
export async function removeBackground(src: Blob, o: { signal: AbortSignal; onNote: (text: string) => void }): Promise<{ blob: Blob; device: 'gpu' | 'cpu' }> {
  if (!session) { session = open(o.onNote, o.signal); session.catch(() => { session = null; }); }
  const { ort, s, device } = await session;
  if (o.signal.aborted) throw new DOMException('Stopped', 'AbortError');
  o.onNote(device === 'gpu' ? 'Removing the background…' : 'Removing the background on the processor (this can take a minute)…');
  const bmp = await loadBitmap(src);
  const w = bmp.width, h = bmp.height;
  // The model looks at a 1024×1024 copy, with the colours scaled the way it was trained.
  const c = document.createElement('canvas'); c.width = SIZE; c.height = SIZE;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, SIZE, SIZE);
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const plane = SIZE * SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) for (let ch = 0; ch < 3; ch++) input[ch * plane + i] = (px[i * 4 + ch] / 255 - MEAN[ch]) / STD[ch];
  const feeds = { [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) };
  const result = await s.run(feeds);
  if (o.signal.aborted) throw new DOMException('Stopped', 'AbortError');
  const out = result[s.outputNames[s.outputNames.length - 1]] ?? result[s.outputNames[0]];
  const raw = out.data as Float32Array;
  // Some exports give probabilities, others raw scores: scores are turned into probabilities.
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < plane; i += 97) { const v = raw[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  const logits = lo < -0.01 || hi > 1.01;
  const m = ctx.createImageData(SIZE, SIZE);
  for (let i = 0; i < plane; i++) {
    const v = logits ? 1 / (1 + Math.exp(-raw[i])) : raw[i];
    m.data[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(v * 255)));
  }
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.putImageData(m, 0, 0);
  const final = document.createElement('canvas'); final.width = w; final.height = h;
  const f = final.getContext('2d')!;
  f.drawImage(bmp, 0, 0);
  f.globalCompositeOperation = 'destination-in';
  f.imageSmoothingQuality = 'high';
  f.drawImage(c, 0, 0, w, h);
  bmp.close();
  return { blob: await toPng(final), device };
}
