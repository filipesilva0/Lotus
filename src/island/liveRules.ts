// Pure helpers for the island's live captions (0.25, live.ts), so core tests can check them.

export const RATE = 16000;

/** 16-bit samples from the app shell → Whisper's −1…1 floats. */
export function toFloat(bytes: ArrayBuffer): Float32Array {
  const i16 = new Int16Array(bytes, 0, Math.floor(bytes.byteLength / 2));
  const f = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f[i] = i16[i] / 32768;
  return f;
}

/** How loud a piece is (root mean square, 0…1). */
export function loudness(f: Float32Array): number {
  if (!f.length) return 0;
  let s = 0;
  for (let i = 0; i < f.length; i++) s += f[i] * f[i];
  return Math.sqrt(s / f.length);
}

/** Below this it's silence (no one talking, the song paused): Whisper isn't asked. */
export const QUIET = 0.006;

/**
 * How long to gather sound before the next piece goes to Whisper (ms): `base` normally, longer when
 * the last piece took Whisper longer than that, up to 15 s.
 */
export function nextWait(base: number, lastTookMs: number): number {
  return Math.min(15_000, Math.max(base, Math.round(lastTookMs * 1.25)));
}

