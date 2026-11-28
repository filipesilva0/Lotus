// Reading the depth of a picture (0.31) with Depth Anything V2 Small (Apache-2.0), run inside the
// app by ONNX Runtime Web, like the background remover: on the graphics card through WebGPU when
// there is one, on the processor otherwise. Base and Large are non-commercial, so only Small is used.
// The result is a grey picture, near = white, far = black, which is what depth guides expect.

import { loadBitmap } from './canvas';
import { grayImage } from './guideCanvas';
import { depthToGray } from './guides';
import { toolBytes } from './detect';

type Ort = typeof import('onnxruntime-web');
type Session = import('onnxruntime-web').InferenceSession;

/** The model looks at a 518×518 copy (its patches are 14 px), coloured the way it was trained. */
const SIZE = 518;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
let session: Promise<{ ort: Ort; s: Session; device: 'gpu' | 'cpu' }> | null = null;

async function open(note: (t: string) => void, signal?: AbortSignal) {
  const bytes = await toolBytes('depth-small', note, signal);
  note('Loading the depth reader…');
  const ort = (await import('onnxruntime-web/webgpu')) as unknown as Ort;
  ort.env.wasm.numThreads = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 2) - 1));
  if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
    try { return { ort, s: await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] }), device: 'gpu' as const }; }
    catch { /* no usable WebGPU adapter: the processor instead */ }
  }
  return { ort, s: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }), device: 'cpu' as const };
}

/** A depth map of the picture, the same size as the picture. */
export async function depthMap(src: Blob, o: { note: (t: string) => void; signal?: AbortSignal }): Promise<Blob> {
  if (!session) { session = open(o.note, o.signal); session.catch(() => { session = null; }); }
  const { ort, s, device } = await session;
  if (o.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
  o.note(device === 'gpu' ? 'Reading the depth…' : 'Reading the depth on the processor…');
  const bmp = await loadBitmap(src);
  const w = bmp.width, h = bmp.height;
  const c = document.createElement('canvas'); c.width = SIZE; c.height = SIZE;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, SIZE, SIZE);
  bmp.close();
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const plane = SIZE * SIZE;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) for (let ch = 0; ch < 3; ch++) input[ch * plane + i] = (px[i * 4 + ch] / 255 - MEAN[ch]) / STD[ch];
  const result = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
  if (o.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
  const out = result[s.outputNames[0]];
  // [1, 518, 518] or [1, 1, 518, 518]: the last two numbers are the size either way.
  const dims = out.dims;
  const oh = Number(dims[dims.length - 2]), ow = Number(dims[dims.length - 1]);
  return grayImage(depthToGray(out.data as Float32Array), ow, oh, w, h);
}
