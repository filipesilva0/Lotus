// Finding faces, hands and bodies in a picture (0.31) with Google's MediaPipe (Apache-2.0), run inside
// the app. Each finder is a small model (0.3 to 9 MB) the core downloads once into
// Lotus Studio/Models/image/tools. They run on the processor, which is quick for one picture and
// works on every PC, with or without a graphics card.
//
// Chosen over YOLO face finders (AGPL, which would force Lotus's own code open) and the original
// OpenPose (non-commercial).

import { FaceDetector, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import { coreFetch, onCoreEvent, rpc } from '../lib/core';
import { loadBitmap } from './canvas';
import { boxAround, fromMediaPipe, type Box, type Skeleton } from './guides';
import { IMAGE_TOOLS, type ImageToolId } from './tools';

const fileset = { wasmLoaderPath, wasmBinaryPath };

/** A helper model's bytes: downloaded by the core the first time (with a note on how far it is). */
export type ToolBytes = (id: ImageToolId, note: (text: string) => void, signal?: AbortSignal) => Promise<Uint8Array>;

export const coreToolBytes: ToolBytes = async (id, note, signal) => {
  const genId = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const t = IMAGE_TOOLS[id];
  const off = onCoreEvent((e) => {
    if (e.type === 'image-tool' && e.genId === genId && e.total) note(`Downloading ${t.purpose} (once): ${Math.round((e.done / e.total) * 100)}%`);
  });
  const stop = () => void rpc('image_cancel', { genId }).catch(() => undefined);
  signal?.addEventListener('abort', stop, { once: true });
  try { await rpc('image_tool_ensure', { id, genId }); }
  finally { off(); signal?.removeEventListener('abort', stop); }
  return new Uint8Array(await (await coreFetch(`/v1/image-tool/${id}`)).arrayBuffer());
};

let source: ToolBytes = coreToolBytes;
/** For the screenshot script and tests: read helper models from somewhere other than the core. */
export const setToolSource = (fn: ToolBytes) => { source = fn; faces = hands = poses = null; };
export const toolBytes: ToolBytes = (id, note, signal) => source(id, note, signal);

let faces: Promise<FaceDetector> | null = null;
let hands: Promise<HandLandmarker> | null = null;
let poses: Promise<PoseLandmarker> | null = null;
const once = <T,>(p: Promise<T>, clear: () => void) => { p.catch(clear); return p; };

async function picture(src: Blob): Promise<{ bmp: ImageBitmap; w: number; h: number }> {
  const bmp = await loadBitmap(src);
  return { bmp, w: bmp.width, h: bmp.height };
}

/** Faces, as boxes in pixels. Small faces in a big picture are looked for again in four overlapping quarters. */
export async function findFaces(src: Blob, note: (t: string) => void, signal?: AbortSignal): Promise<Box[]> {
  if (!faces) faces = once((async () => FaceDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: await toolBytes('mp-face', note, signal), delegate: 'CPU' }, runningMode: 'IMAGE', minDetectionConfidence: 0.5,
  }))(), () => { faces = null; });
  const d = await faces;
  note('Looking for faces…');
  const { bmp, w, h } = await picture(src);
  const boxes: Box[] = [];
  const add = (r: ReturnType<FaceDetector['detect']>, ox: number, oy: number, s: number) => {
    for (const f of r.detections) { const b = f.boundingBox; if (b) boxes.push({ x: ox + b.originX / s, y: oy + b.originY / s, w: b.width / s, h: b.height / s }); }
  };
  add(d.detect(bmp), 0, 0, 1);
  // The short-range finder is made for faces that fill a good part of the picture.
  if (Math.max(w, h) >= 640) {
    const cw = Math.round(w * 0.6), ch = Math.round(h * 0.6);
    for (const [ox, oy] of [[0, 0], [w - cw, 0], [0, h - ch], [w - cw, h - ch]]) {
      const c = document.createElement('canvas');
      const s = Math.min(2, 1024 / Math.max(cw, ch));
      c.width = Math.round(cw * s); c.height = Math.round(ch * s);
      c.getContext('2d')!.drawImage(bmp, ox, oy, cw, ch, 0, 0, c.width, c.height);
      add(d.detect(c), ox, oy, s);
    }
  }
  bmp.close();
  return boxes;
}

/** Hands, as boxes in pixels (from each hand's 21 points). */
export async function findHands(src: Blob, note: (t: string) => void, signal?: AbortSignal): Promise<Box[]> {
  if (!hands) hands = once((async () => HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: await toolBytes('mp-hand', note, signal), delegate: 'CPU' }, runningMode: 'IMAGE', numHands: 6, minHandDetectionConfidence: 0.35,
  }))(), () => { hands = null; });
  const d = await hands;
  note('Looking for hands…');
  const { bmp, w, h } = await picture(src);
  const r = d.detect(bmp);
  bmp.close();
  return r.landmarks.map((lm) => boxAround(lm, w, h)).filter((b): b is Box => !!b);
}

/** Everyone's pose, as OpenPose stick figures (0..1 across and down), up to four people. */
export async function findPoses(src: Blob, note: (t: string) => void, signal?: AbortSignal): Promise<Skeleton[]> {
  if (!poses) poses = once((async () => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: await toolBytes('mp-pose', note, signal), delegate: 'CPU' }, runningMode: 'IMAGE', numPoses: 4, minPoseDetectionConfidence: 0.4,
  }))(), () => { poses = null; });
  const d = await poses;
  note('Finding the pose…');
  const { bmp } = await picture(src);
  const r = d.detect(bmp);
  bmp.close();
  return r.landmarks.map((lm) => fromMediaPipe(lm)).filter((sk) => sk.filter(Boolean).length >= 4);
}
