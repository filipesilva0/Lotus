// Speech to text for long recordings (0.8.2). Decodes the file at 16 kHz mono (what Whisper uses,
// and small enough for a couple of hours of audio), cuts it at quiet moments into parts Whisper can
// hear (≤ 28 s), transcribes them one by one, and keeps going while you use other pages. The
// finished transcript is added to the Voice page's history (`lotus.voice.builtin.v1`).

import { useSyncExternalStore } from 'react';
import { kv } from '../lib/store';
import { uid } from '../lib/persist';
import { reportActivity } from '../lib/bus';
import { builtinTranscribe } from './voice';
import { Segment, splitPoints } from './studio';
import { turnParts, type SpeakerTurn } from './studio2';
import { onCoreEvent, rpc, saveMedia } from '../lib/core';

/** 0.32: options for one recording. `speakers`: tell voices apart (0 = Lotus decides how many; undefined = off). */
export interface SttOptions { name: string; model?: string; modelTitle: string; language?: string; speakers?: number }

const RATE = 16000;
export const HISTORY_EVENT = 'lotus-voice-history';

export interface SttJob {
  id: string;
  name: string;
  state: 'reading' | 'speakers' | 'working' | 'done' | 'error' | 'stopped';
  /** 0.32: what is happening while telling speakers apart (a first download, or listening). */
  note?: string;
  part: number;
  parts: number;
  seconds: number;
  segments: (Segment & { speaker?: number })[];
  started: number;
  error?: string;
  /** Recordings waiting their turn (0.9.5: several can be dropped at once). */
  waiting?: string[];
}

let job: SttJob | null = null;
let ctrl: AbortController | null = null;
/** Recordings queued behind the one being written down. */
let queue: { blob: Blob; o: SttOptions }[] = [];
const waitingNames = () => queue.map((q) => q.o.name);
const subs = new Set<() => void>();
const set = (j: SttJob | null) => { job = j && { ...j, waiting: busyState(j.state) ? waitingNames() : [] }; subs.forEach((f) => f()); };
/** Still reading, telling speakers apart or writing down. */
export const busyState = (s?: SttJob['state']) => s === 'reading' || s === 'speakers' || s === 'working';

export const sttJob = () => job;
export function useSttJob(): SttJob | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => job, () => job);
}

/** 16-bit PCM WAV from mono samples. */
export function wavOf(samples: Float32Array, rate = RATE): Blob {
  const data = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(data);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([data], { type: 'audio/wav' });
}

/** Any audio or video the window can decode → 16 kHz mono samples. */
async function decodeMono(blob: Blob): Promise<Float32Array> {
  const ctx = new AudioContext({ sampleRate: RATE });
  try {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (buf.numberOfChannels === 1) return buf.getChannelData(0);
    const out = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / buf.numberOfChannels; }
    return out;
  } finally { void ctx.close(); }
}

/** Adds a finished transcript to the Voice page history. */
function keep(j: SttJob, model: string, language?: string) {
  const speakers = j.segments.some((x) => x.speaker);
  let h: { clips: unknown[]; transcripts: unknown[] } = { clips: [], transcripts: [] };
  try { h = { clips: [], transcripts: [], ...JSON.parse(kv.getItem('lotus.voice.builtin.v1') || '{}') }; } catch { /* fresh */ }
  const text = j.segments.map((s) => s.text.trim()).filter(Boolean).join(' ');
  h.transcripts = [{ id: j.id, text, model, source: j.name, seconds: j.seconds, segments: j.segments, ts: Date.now(), ...(language ? { language } : {}), ...(speakers ? { speakers: true } : {}) }, ...h.transcripts].slice(0, 300);
  kv.setItem('lotus.voice.builtin.v1', JSON.stringify(h));
  window.dispatchEvent(new Event(HISTORY_EVENT));
}

/**
 * Transcribes a recording of any length. One at a time: while one is being written down, more are
 * queued and start on their own (returns 'queued').
 */
export function transcribeLong(blob: Blob, o: SttOptions): 'started' | 'queued' {
  if (job && busyState(job.state)) {
    queue.push({ blob, o });
    set({ ...job, waiting: waitingNames() });
    return 'queued';
  }
  start(blob, o);
  return 'started';
}

function next() {
  const n = queue.shift();
  if (n) start(n.blob, n.o);
}

function start(blob: Blob, o: SttOptions) {
  const c = new AbortController(); ctrl = c;
  const j: SttJob = { id: uid('vt'), name: o.name, state: 'reading', part: 0, parts: 0, seconds: 0, segments: [], started: Date.now(), waiting: waitingNames() };
  set(j);
  const activity = `stt-${j.id}`;
  reportActivity({ id: activity, kind: 'voice', label: 'Reading audio' });
  void (async () => {
    try {
      let samples: Float32Array;
      try { samples = await decodeMono(blob); }
      catch { throw new Error(`Lotus couldn’t read ${o.name}. Try a WAV, MP3, M4A, OGG or an MP4 video.`); }
      const seconds = samples.length / RATE;
      if (seconds < 0.3) throw new Error(`${o.name} has no sound in it.`);
      // 0.32: who said what. The voices are told apart first, then each turn is written down on its own.
      let parts: { start: number; end: number; speaker?: number }[] | null = null;
      if (o.speakers !== undefined) {
        set({ ...j, state: 'speakers', seconds, note: 'Telling the voices apart…' });
        reportActivity({ id: activity, kind: 'voice', label: 'Telling voices apart' });
        const turns = await findSpeakers(samples, o.speakers, (note) => { const cur = sttJob(); if (cur && cur.id === j.id) set({ ...cur, note }); }, c.signal);
        parts = turns.length ? turnParts(turns).map((t) => ({ start: Math.round(t.start * RATE), end: Math.min(samples.length, Math.round(t.end * RATE)), speaker: t.speaker })) : null;
      }
      if (!parts) { let from = 0; parts = splitPoints(samples, RATE).map((cut) => { const p = { start: from, end: cut }; from = cut; return p; }); }
      set({ ...(sttJob() ?? j), state: 'working', parts: parts.length, seconds, note: undefined });
      for (let i = 0; i < parts.length; i++) {
        if (c.signal.aborted) throw new DOMException('Stopped', 'AbortError');
        const p = parts[i];
        const part = samples.subarray(p.start, p.end);
        const text = part.length > RATE * 0.25 ? (await builtinTranscribe(wavOf(part), o.model)).trim() : '';
        const seg: Segment & { speaker?: number } = { start: p.start / RATE, end: p.end / RATE, text, ...(p.speaker ? { speaker: p.speaker } : {}) };
        const cur = sttJob()!;
        set({ ...cur, part: i + 1, segments: [...cur.segments, seg] });
        reportActivity({ id: activity, kind: 'voice', label: `${i + 1}/${parts.length}`, progress: (i + 1) / parts.length });
      }
      const done = { ...sttJob()!, state: 'done' as const };
      set(done);
      if (done.segments.some((s) => s.text)) keep(done, o.modelTitle, o.language);
      else set({ ...done, state: 'error', error: `Lotus heard no speech in ${o.name}.` });
      reportActivity({ id: activity, kind: 'voice', label: 'Transcript ready', done: true });
    } catch (e) {
      const cur = sttJob() ?? j;
      const stopped = c.signal.aborted;
      // Whatever was already written down is kept when you stop.
      if (stopped && cur.segments.some((s) => s.text)) keep({ ...cur, name: `${cur.name} (stopped)` }, o.modelTitle, o.language);
      set({ ...cur, state: stopped ? 'stopped' : 'error', error: stopped ? undefined : (e as Error).message });
      reportActivity({ id: activity, kind: 'voice', label: 'Transcript', done: true });
    } finally {
      if (ctrl === c) ctrl = null;
      // Stop also drops the ones waiting; otherwise the next recording starts.
      if (c.signal.aborted) { queue = []; const cur = sttJob(); if (cur) set({ ...cur, waiting: [] }); } else next();
    }
  })();
}

export const stopTranscribing = () => ctrl?.abort();
export const clearSttJob = () => { if (job && !busyState(job.state)) set(null); };

/**
 * Speaker turns for the whole recording (0.32): the 16 kHz audio is saved for the core, which runs
 * sherpa-onnx's speaker finder (two small models are downloaded the first time) and deletes the file.
 */
async function findSpeakers(samples: Float32Array, speakers: number, onNote: (n: string) => void, signal: AbortSignal): Promise<SpeakerTurn[]> {
  const saved = await saveMedia(wavOf(samples), 'speakers');
  const genId = `spk${Date.now().toString(36)}`;
  const off = onCoreEvent((e) => {
    if (e.type !== 'voice-tool' || e.genId !== genId) return;
    const done = Number(e.done) || 0, total = Number(e.total) || 0;
    onNote(total ? `Downloading the speaker finder once · ${Math.round((done / total) * 100)}%` : 'Downloading the speaker finder once…');
  });
  try {
    if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
    const r = await rpc<{ turns: SpeakerTurn[] }>('stt_speakers', { path: saved.path, speakers, genId });
    return r.turns ?? [];
  } finally { off(); }
}
