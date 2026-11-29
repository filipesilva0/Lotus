// Web Audio rendering for the voice studio (0.8.2): effects after speaking, long texts joined from
// chunks, and stories mixed to one file. Everything runs in the window with OfflineAudioContext.

import { encodeWav } from '../lib/audio';
import { tagWavBlob } from '../lib/wavTag';

/** Lotus-made audio is tagged "Made with Lotus" inside the file (0.17.0). */
const lotusWav = (buf: AudioBuffer): Promise<Blob> => tagWavBlob(encodeWav(buf));
import { Effects, effectTail, pitchRate, withEffects } from './studio';
import { duckSpans } from './studio2';
export { duckSpans };

const RATE = 24000;

async function decode(blob: Blob): Promise<AudioBuffer> {
  const ctx = new AudioContext();
  try { return await ctx.decodeAudioData(await blob.arrayBuffer()); } finally { void ctx.close(); }
}

/** A soft-clipping curve (k = how hard). */
function softClip(k: number): Float32Array<ArrayBuffer> {
  const c = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)); }
  return c;
}

/** Two seconds of quiet white noise (breath). */
function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const len = ctx.sampleRate * 2;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let seed = 11;
  for (let i = 0; i < len; i++) { seed = (seed * 16807) % 2147483647; d[i] = (seed / 2147483647 * 2 - 1) * 0.08; }
  return buf;
}

/** A reverb impulse: decaying noise, longer for bigger rooms. */
function impulse(ctx: BaseAudioContext, room: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * (0.3 + room * 2.7)));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 * 2 - 1; };
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = rnd() * Math.pow(1 - i / len, 2 + (1 - room) * 3);
  }
  return buf;
}

/** Builds the effect chain from `input` to `ctx.destination` (used for files and for live preview). */
export function effectChain(ctx: BaseAudioContext, input: AudioNode, fx: Effects, start = 0, duration = 0): void {
  let node: AudioNode = input;
  const link = (n: AudioNode) => { node.connect(n); node = n; return n; };
  if (fx.band === 'wall') {
    // 0.32: the next room: only the low part of the voice gets through.
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 650; lp.Q.value = 0.5; link(lp);
  } else if (fx.band !== 'off') {
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = fx.band === 'phone' ? 300 : fx.band === 'megaphone' ? 700 : 500; link(hp);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = fx.band === 'phone' ? 3400 : fx.band === 'megaphone' ? 3200 : 2800; link(lp);
    if (fx.band === 'radio' || fx.band === 'megaphone') { const sh = ctx.createWaveShaper(); sh.curve = softClip(fx.band === 'megaphone' ? 12 : 4); link(sh); }
    if (fx.band === 'megaphone') { const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 1800; pk.Q.value = 1.2; pk.gain.value = 8; link(pk); }
  }
  if (fx.drive > 0) {
    // Warm overdrive, mixed with the clean voice so words stay clear.
    const sh = ctx.createWaveShaper(); sh.curve = softClip(2 + fx.drive * 30); sh.oversample = '2x';
    const dry = ctx.createGain(); dry.gain.value = 1 - fx.drive * 0.6;
    const wet = ctx.createGain(); wet.gain.value = fx.drive * 0.6;
    const sum = ctx.createGain();
    node.connect(dry).connect(sum); node.connect(sh).connect(wet).connect(sum);
    node = sum;
  }
  if (fx.tremble > 0) {
    // A shaky voice: the pitch wobbles (a moving delay) and the loudness too, about six times a second.
    const d = ctx.createDelay(0.05); d.delayTime.value = 0.006;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 5.5;
    const depth = ctx.createGain(); depth.gain.value = 0.0018 * fx.tremble; lfo.connect(depth).connect(d.delayTime);
    const amp = ctx.createGain(); amp.gain.value = 1 - fx.tremble * 0.2;
    const ampDepth = ctx.createGain(); ampDepth.gain.value = fx.tremble * 0.2; lfo.connect(ampDepth).connect(amp.gain);
    lfo.start(start);
    link(d); link(amp);
  }
  if (fx.chorus > 0) {
    // Two copies a few milliseconds late, each drifting slowly: a doubled, dreamy voice.
    const sum = ctx.createGain();
    const dry = ctx.createGain(); dry.gain.value = 1; node.connect(dry).connect(sum);
    [[0.021, 0.27], [0.031, 0.41]].forEach(([base, rate]) => {
      const d = ctx.createDelay(0.1); d.delayTime.value = base;
      const lfo = ctx.createOscillator(); lfo.frequency.value = rate;
      const depth = ctx.createGain(); depth.gain.value = 0.004; lfo.connect(depth).connect(d.delayTime); lfo.start(start);
      const wet = ctx.createGain(); wet.gain.value = fx.chorus * 0.55;
      node.connect(d).connect(wet).connect(sum);
    });
    node = sum;
  }
  if (fx.air > 0) {
    // Breath: soft hiss that is only there while the voice is, for whispers.
    const env = ctx.createWaveShaper(); const c = new Float32Array(1024); for (let i = 0; i < 1024; i++) c[i] = Math.abs(i / 512 - 1); env.curve = c;
    const smooth = ctx.createBiquadFilter(); smooth.type = 'lowpass'; smooth.frequency.value = 25;
    const noise = ctx.createBufferSource(); noise.buffer = noiseBuffer(ctx); noise.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500;
    const gate = ctx.createGain(); gate.gain.value = 0;
    const level = ctx.createGain(); level.gain.value = fx.air * 3;
    node.connect(env).connect(smooth).connect(level).connect(gate.gain);
    const sum = ctx.createGain();
    node.connect(sum);
    noise.connect(hp).connect(gate).connect(sum);
    noise.start(start);
    node = sum;
  }
  if (fx.bass) { const f = ctx.createBiquadFilter(); f.type = 'lowshelf'; f.frequency.value = 200; f.gain.value = fx.bass; link(f); }
  if (fx.treble) { const f = ctx.createBiquadFilter(); f.type = 'highshelf'; f.frequency.value = 4000; f.gain.value = fx.treble; link(f); }
  if (fx.robot > 0) {
    // Ring modulation: the signal times a 50 Hz wave, mixed with the dry voice.
    const ring = ctx.createGain(); ring.gain.value = 0;
    const osc = ctx.createOscillator(); osc.frequency.value = 50; osc.connect(ring.gain); osc.start(start);
    const dry = ctx.createGain(); dry.gain.value = 1 - fx.robot;
    const wet = ctx.createGain(); wet.gain.value = fx.robot;
    const sum = ctx.createGain();
    node.connect(dry).connect(sum); node.connect(ring).connect(wet).connect(sum);
    node = sum;
  }
  if (fx.compress > 0) {
    // Evens out loud and quiet words (a compressor), then brings the level back up.
    const c = ctx.createDynamicsCompressor();
    c.threshold.value = -12 - fx.compress * 24; c.ratio.value = 2 + fx.compress * 8; c.knee.value = 12; c.attack.value = 0.005; c.release.value = 0.15;
    const makeup = ctx.createGain(); makeup.gain.value = Math.pow(10, (fx.compress * 9) / 20);
    link(c); link(makeup);
  }
  const out = ctx.createGain();
  out.gain.value = Math.pow(10, fx.volume / 20);
  if (duration > 0 && (fx.fadeIn > 0 || fx.fadeOut > 0)) {
    const g = out.gain, v = g.value;
    if (fx.fadeIn > 0) { g.setValueAtTime(0.0001, start); g.linearRampToValueAtTime(v, start + Math.min(fx.fadeIn, duration / 2)); }
    if (fx.fadeOut > 0) { const t = start + duration; g.setValueAtTime(v, Math.max(start, t - fx.fadeOut)); g.linearRampToValueAtTime(0.0001, t); }
  }
  const pre = node;
  if (fx.room > 0 || fx.echo > 0) {
    const dry = ctx.createGain(); dry.gain.value = 1;
    pre.connect(dry).connect(out);
    if (fx.room > 0) { const cv = ctx.createConvolver(); cv.buffer = impulse(ctx, fx.room); const wet = ctx.createGain(); wet.gain.value = fx.room * 0.6; pre.connect(cv).connect(wet).connect(out); }
    if (fx.echo > 0) {
      const d = ctx.createDelay(2); d.delayTime.value = 0.28;
      const fb = ctx.createGain(); fb.gain.value = Math.min(0.75, fx.echo * 0.7);
      const wet = ctx.createGain(); wet.gain.value = fx.echo * 0.6;
      pre.connect(d); d.connect(fb).connect(d); d.connect(wet).connect(out);
    }
  } else pre.connect(out);
  out.connect(ctx.destination);
}

function normalize(buf: AudioBuffer) {
  let peak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) for (const v of buf.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
  if (peak < 1e-4) return;
  const k = 0.891 / peak; // −1 dB
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
}

/** Applies effects to a spoken clip and returns a new WAV. */
export async function applyEffects(blob: Blob, effects: Partial<Effects>): Promise<Blob> {
  const fx = withEffects(effects);
  const src = await decode(blob);
  const rate = pitchRate(fx.pitch);
  const dur = src.duration / rate;
  const ctx = new OfflineAudioContext(1, Math.ceil((dur + effectTail(fx)) * src.sampleRate) + 1, src.sampleRate);
  const node = ctx.createBufferSource(); node.buffer = src; node.playbackRate.value = rate;
  effectChain(ctx, node, fx, 0, dur);
  node.start(0);
  const out = await ctx.startRendering();
  if (fx.normalize) normalize(out);
  return lotusWav(out);
}

/**
 * Joins clips (long texts spoken in parts) with a short pause between them. 0.32: `pause` can give each
 * gap its own length (delivery tags like [pause 2s]); `lead` is silence before the first clip.
 */
export async function joinClips(blobs: Blob[], pause: number | number[] = 0.25, lead = 0): Promise<Blob> {
  if (blobs.length === 1 && !lead) return blobs[0];
  const bufs = await Promise.all(blobs.map(decode));
  const rate = bufs[0]?.sampleRate ?? RATE;
  const gap = (i: number) => (Array.isArray(pause) ? pause[i] ?? 0.25 : pause);
  const total = lead + bufs.reduce((s, b, i) => s + b.duration + (i < bufs.length - 1 ? gap(i) : 0), 0);
  const ctx = new OfflineAudioContext(1, Math.ceil(total * rate) + 1, rate);
  let t = lead;
  bufs.forEach((b, i) => { const n = ctx.createBufferSource(); n.buffer = b; n.connect(ctx.destination); n.start(t); t += b.duration + gap(i); });
  return lotusWav(await ctx.startRendering());
}

/** Length of a clip in seconds. */
export async function clipSeconds(blob: Blob): Promise<number> { return (await decode(blob)).duration; }

/** 0.32: a story's music track: a file played under the voices, repeated to the end, quieter while someone talks. */
export interface MusicBed { blob: Blob; gain: number; duck: boolean; loop: boolean }

/** Adds the music bed to a context: looped (or once) to `end`, dipped under each spoken part, faded out at the end. */
function addMusic(ctx: BaseAudioContext, buf: AudioBuffer, m: MusicBed, spans: { start: number; end: number }[], end: number, t0 = 0, from = 0) {
  const n = ctx.createBufferSource(); n.buffer = buf; n.loop = m.loop;
  const g = ctx.createGain();
  const level = m.gain;
  g.gain.setValueAtTime(level, t0);
  if (m.duck) {
    for (const p of duckSpans(spans)) {
      if (p.end <= from) continue;
      const a = t0 + Math.max(0, p.start - from), b = t0 + Math.max(0, p.end - from);
      g.gain.setValueAtTime(level, Math.max(t0, a - 0.25)); g.gain.linearRampToValueAtTime(level * 0.3, a);
      g.gain.setValueAtTime(level * 0.3, b); g.gain.linearRampToValueAtTime(level, b + 0.4);
    }
  }
  const stop = t0 + Math.max(0.1, end - from);
  g.gain.setValueAtTime(level, Math.max(t0, stop - 1.5)); g.gain.linearRampToValueAtTime(0.0001, stop);
  n.connect(g).connect(ctx.destination);
  n.start(t0, m.loop ? from % Math.max(0.01, buf.duration) : Math.min(from, buf.duration));
  n.stop(stop);
}

/** Mixes a story's clips at their places (start seconds, volume) into one WAV, with an optional music bed. */
export async function mixStory(parts: { blob: Blob; start: number; gain: number }[], music?: MusicBed | null): Promise<Blob> {
  const bufs = await Promise.all(parts.map((p) => decode(p.blob)));
  const rate = bufs[0]?.sampleRate ?? RATE;
  const speechEnd = parts.reduce((m, p, i) => Math.max(m, p.start + bufs[i].duration), 0);
  const end = music ? speechEnd + 1.5 : speechEnd;
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(end * rate) + 1), rate);
  parts.forEach((p, i) => { const n = ctx.createBufferSource(); n.buffer = bufs[i]; const g = ctx.createGain(); g.gain.value = p.gain; n.connect(g).connect(ctx.destination); n.start(p.start); });
  if (music) addMusic(ctx, await decode(music.blob), music, parts.map((p, i) => ({ start: p.start, end: p.start + bufs[i].duration })), end);
  const out = await ctx.startRendering();
  let peak = 0;
  for (const v of out.getChannelData(0)) peak = Math.max(peak, Math.abs(v));
  if (peak > 0.99) normalize(out);
  return lotusWav(out);
}

/** Plays several clips together at their places (story preview). Returns a stop function. */
export function playTogether(parts: { blob: Blob; start: number; gain: number }[], onEnd: () => void, from = 0, music?: MusicBed | null): () => void {
  const ctx = new AudioContext();
  let stopped = false;
  void (async () => {
    const bufs = await Promise.all(parts.map(async (p) => ctx.decodeAudioData(await p.blob.arrayBuffer())));
    const bed = music ? await ctx.decodeAudioData(await music.blob.arrayBuffer()) : null;
    if (stopped) return;
    const t0 = ctx.currentTime + 0.05;
    let last = 0;
    if (bed && music) {
      const end = parts.reduce((m, p, i) => Math.max(m, p.start + bufs[i].duration), 0) + 1.5;
      addMusic(ctx, bed, music, parts.map((p, i) => ({ start: p.start, end: p.start + bufs[i].duration })), end, t0, from);
      last = Math.max(0, end - from);
    }
    parts.forEach((p, i) => {
      const end = p.start + bufs[i].duration;
      if (end <= from) return;
      const n = ctx.createBufferSource(); n.buffer = bufs[i];
      const g = ctx.createGain(); g.gain.value = p.gain;
      n.connect(g).connect(ctx.destination);
      const offset = Math.max(0, from - p.start);
      n.start(t0 + Math.max(0, p.start - from), offset);
      last = Math.max(last, end - from);
    });
    setTimeout(() => { if (!stopped) { stopped = true; void ctx.close(); onEnd(); } }, last * 1000 + 200);
  })();
  return () => { if (!stopped) { stopped = true; void ctx.close(); onEnd(); } };
}

/** Plays a clip through effects live (effect preview while adjusting). Returns a stop function. */
export function previewEffects(blob: Blob, effects: Partial<Effects>, onEnd: () => void): () => void {
  const fx = withEffects(effects);
  const ctx = new AudioContext();
  let stopped = false;
  void (async () => {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (stopped) return;
    const n = ctx.createBufferSource(); n.buffer = buf; n.playbackRate.value = pitchRate(fx.pitch);
    const dur = buf.duration / n.playbackRate.value;
    effectChain(ctx, n, fx, ctx.currentTime, dur);
    n.start();
    setTimeout(() => { if (!stopped) { stopped = true; void ctx.close(); onEnd(); } }, (dur + effectTail(fx)) * 1000 + 100);
  })();
  return () => { if (!stopped) { stopped = true; void ctx.close(); onEnd(); } };
}
