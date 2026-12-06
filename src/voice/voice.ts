// Talking with Lotus (session 16).
//
//   speak(text)   Lotus's own voice engine when Settings → Engines picks it (session 17: sherpa-onnx with a
//                 Kokoro or Piper voice), else Voicebox when it is running, otherwise the system's own
//                 voice (Windows/macOS speech through the web view). Resolves when it has finished.
//   listen()      records until you stop talking (a short silence after speech), then transcribes with
//                 the built-in Whisper (session 17) or Voicebox's.
//   voiceState    'idle' | 'speaking' | 'listening' | 'transcribing', mirrored to the island.
//
// Settings (Settings → Voice): voiceNotify speaks agent questions and "done" notices; voiceAnswer
// listens for the answer after a spoken question.

import { MicRecorder, micErrorMessage } from '../lib/audio';
import { emitEvent } from '../lib/bus';
import { kv } from '../lib/store';
import { engineChoice } from '../lib/engineDefaults';
import { voicebox } from '../services/voicebox';
import { deleteMedia, loadMedia, rpc, saveMedia, type SavedMedia } from '../lib/core';
import { builtinsNow, refreshBuiltins } from '../lib/builtins';
import { playThroughLoop, stopPlayback } from './echo';
import { GSV_ID, gsvSpeech } from './gptsovits';
import { builtinEngineOf, entryById } from '../models/library';
import { proUnlocked } from '../lib/pro';
import { pauseStart, pauseStep, turnStart, turnStep } from './turnRules';

/** Settings → Engines → Voice, and the built-in voice and dictation models picked there. */
export function builtinVoicePrefs(): { on: boolean; voice: string; speaker: number; dictation: string; language: string } {
  let s: Record<string, unknown> = {};
  try { s = JSON.parse(kv.getItem('lotus.settings.v1') || '{}'); } catch { /* defaults */ }
  const b = builtinsNow();
  const voices = b.models.filter((m) => m.kind === 'voice');
  const dict = b.models.filter((m) => m.kind === 'dictation');
  const voice = voices.find((m) => m.id === s.builtinVoice)?.id ?? voices[0]?.id ?? '';
  const dictation = dict.find((m) => m.id === s.builtinDictation)?.id ?? dict[0]?.id ?? '';
  const LANG: Record<string, string> = { English: 'en', Portuguese: 'pt', Spanish: 'es', French: 'fr', German: 'de', Italian: 'it', Dutch: 'nl', Japanese: 'ja', Chinese: 'zh', Korean: 'ko', Russian: 'ru' };
  return { on: engineChoice(kv.getItem('lotus.settings.v1')).voiceEngine === 'builtin', voice, speaker: typeof s.builtinSpeaker === 'number' ? s.builtinSpeaker : 0, dictation, language: LANG[String(s.whisperLanguage ?? '')] ?? '' };
}

const builtinReady = (engine: 'sherpa' | 'zonos') => builtinsNow().engines.some((e) => e.id === engine && e.installed);
/** Whether a downloaded voice model runs on ZONOS3 (0.43). */
export const isZonosModel = (id: string) => {
  const m = builtinsNow().models.find((x) => x.id === id);
  return builtinEngineOf({ kind: 'voice', voice: entryById(m?.entryId ?? id)?.voice }) === 'zonos';
};

/** Speaks with the built-in engine; returns the saved audio (the caller decides whether to keep it). */
export async function builtinSpeech(text: string, o: { voice?: string; speaker?: number; speed?: number; reference?: string; referenceText?: string; steps?: number; /** 0.32: the language to speak in (GPT-SoVITS). */ language?: string } = {}): Promise<SavedMedia> {
  const p = builtinVoicePrefs();
  // Voices made with GPT-SoVITS (0.15.0) are spoken by that program, started by Lotus when needed.
  if (o.voice === GSV_ID) return gsvSpeech(text, { reference: o.reference, referenceText: o.referenceText, speed: o.speed, language: o.language || p.language || undefined });
  if (!builtinsNow().loaded) await refreshBuiltins();
  const voice = o.voice ?? p.voice;
  if (!voice) throw new Error('No voice is downloaded yet. Get one in Settings → Models.');
  // 0.43: ZONOS3-Mini voices run in their own engine, and speak the language they're given.
  const zonos = isZonosModel(voice);
  if (zonos && !builtinReady('zonos')) throw new Error('ZONOS3 voices need the ZONOS3 engine. Install it in Settings → Models (Lotus Engines).');
  if (!zonos && !builtinReady('sherpa')) throw new Error('Lotus\'s voice engine isn\'t installed yet. Get it in Settings → Models.');
  const language = zonos ? o.language || p.language || undefined : undefined;
  return rpc<SavedMedia>('tts_builtin', { voice, text, speaker: o.speaker ?? p.speaker, speed: o.speed ?? 1, reference: o.reference, referenceText: o.referenceText, steps: o.steps, language });
}

/**
 * 0.25: the island's teleprompter. Each time Lotus starts saying something aloud, the island hears
 * what it says and how long it takes (ms), so it can show it line by line, like song lyrics.
 */
let sayN = 0;
/** How long `text` takes to say at an everyday pace (≈ 14 characters a second), when the audio doesn't say. */
export const sayMs = (text: string) => Math.max(900, Math.round(text.length / 14 * 1000));
export function announceSay(text: string, ms?: number) {
  const t = text.trim();
  if (!t) return;
  void emitEvent('voice:say', { id: ++sayN, text: t, ms: ms && Number.isFinite(ms) && ms > 0 ? Math.round(ms) : sayMs(t), at: Date.now() }).catch(() => undefined);
}
const announceWhenPlaying = (a: HTMLAudioElement, text: string) => { a.onplaying = () => { a.onplaying = null; announceSay(text, a.duration * 1000); }; };

async function viaBuiltin(text: string): Promise<boolean> {
  if (!builtinVoicePrefs().on) return false;
  try {
    // The voice picked on the Voice page (yours or a built-in speaker, with its effects).
    const studio = await import('./useStudio');
    const v = studio.currentVoice();
    const m = v ? await studio.speakWith(v, text) : await builtinSpeech(text);
    const url = URL.createObjectURL(await loadMedia(m.path));
    void deleteMedia(m.path).catch(() => undefined); // spoken notices aren't kept
    const a = new Audio(url);
    current = a;
    announceWhenPlaying(a, text);
    await new Promise<void>((done) => { a.onended = () => done(); a.onerror = () => done(); void a.play().catch(() => done()); });
    URL.revokeObjectURL(url);
    return true;
  } catch { return false; }
}

/** Turns a WAV recording into text with the built-in Whisper. `warm` keeps Whisper loaded for the next turn (calls). */
export async function builtinTranscribe(wav: Blob, model?: string, o: { warm?: boolean } = {}): Promise<string> {
  const p = builtinVoicePrefs();
  const m = model ?? p.dictation;
  if (!builtinReady('sherpa')) throw new Error('Lotus\'s voice engine isn\'t installed yet. Get it in Settings → Models.');
  if (!m) throw new Error('No dictation model is downloaded yet. Get Whisper in Settings → Models.');
  const saved = await saveMedia(wav, 'recording');
  return (await rpc<{ text: string }>('stt_builtin', { model: m, path: saved.path, language: p.language || undefined, warm: o.warm || undefined })).text.trim();
}

/**
 * Gets a call ready (0.15.0): loads Whisper into a warm dictation server and speaks a word into
 * nothing, so the voice model's files are read from disk before the first answer. Best effort.
 */
export async function warmVoice(): Promise<void> {
  const p = builtinVoicePrefs();
  if (!p.on || !builtinReady('sherpa')) return;
  const jobs: Promise<unknown>[] = [];
  if (p.dictation) jobs.push(rpc('stt_warm', { model: p.dictation, language: p.language || undefined }).catch(() => undefined));
  jobs.push(synthesize('Hello.').then((b) => b && undefined).catch(() => undefined));
  await Promise.all(jobs);
}

/**
 * Makes the audio for `text` with Lotus's own voice engine without playing it (null when Settings →
 * Engines doesn't use Lotus's engine). Calls make the next sentence while the current one plays.
 */
export async function synthesize(text: string): Promise<Blob | null> {
  if (!builtinVoicePrefs().on) return null;
  const t = speakable(text);
  if (!t) return null;
  const studio = await import('./useStudio');
  const v = studio.currentVoice();
  // 0.21.1: the same effects as the Speak page (they did nothing on calls before), minus Echo and fades.
  const m = v ? await studio.speakWith(v, t, { only: studio.callVoiceEffects(v) }) : await builtinSpeech(t);
  try { return await loadMedia(m.path); }
  finally { void deleteMedia(m.path).catch(() => undefined); }
}

/** Plays audio made by synthesize(); resolves when it ends or hush() stops it. */
export async function playSpeech(audio: Blob, o: { direct?: boolean; /** 0.25: what it says, for the island's teleprompter. */ text?: string } = {}): Promise<void> {
  setState('speaking');
  try { await playThroughLoop(audio, { direct: o.direct, onStart: o.text ? (sec) => announceSay(o.text!, sec * 1000) : undefined }); } finally { if (state === 'speaking') setState('idle'); }
}

/**
 * Turns a recording into text with the engine Settings → Engines picks for voice: Lotus's own Whisper,
 * or Voicebox. Every dictation button uses this (the chat bar, the island), never one engine directly.
 */
export async function transcribe(wav: Blob): Promise<string> {
  if (builtinVoicePrefs().on) return builtinTranscribe(wav);
  const up = await voicebox.health(1000).then(() => true).catch(() => false);
  if (!up) throw new Error('Dictation needs Voicebox running. Start it in Engines, or switch Voice to Lotus in Settings → Engines.');
  return (await voicebox.transcribe(wav)).text.trim();
}

/** Transcribes audio already saved in Lotus Studio (a voice's reference recording, an uploaded file) and keeps it. */
export async function builtinTranscribePath(path: string, o: { model?: string; language?: string } = {}): Promise<string> {
  const p = builtinVoicePrefs();
  const m = o.model ?? p.dictation;
  if (!builtinReady('sherpa')) throw new Error('Lotus\'s voice engine isn\'t installed yet. Get it in Settings → Models.');
  if (!m) throw new Error('No dictation model is downloaded yet. Get Whisper in Settings → Models.');
  return (await rpc<{ text: string }>('stt_builtin', { model: m, path, language: (o.language ?? p.language) || undefined, keep: true })).text.trim();
}

export type VoiceState = 'idle' | 'speaking' | 'listening' | 'transcribing';
let state: VoiceState = 'idle';
const subs = new Set<(s: VoiceState) => void>();
function setState(s: VoiceState) { state = s; subs.forEach((f) => f(s)); void emitEvent('voice:state', s).catch(() => undefined); }
export const voiceState = { get: () => state, on: (f: (s: VoiceState) => void) => { subs.add(f); return () => { subs.delete(f); }; } };

export interface VoicePrefs { notify: boolean; answer: boolean; profile: string }
export function voicePrefs(): VoicePrefs {
  try {
    const s = JSON.parse(kv.getItem('lotus.settings.v1') || '{}');
    return { notify: s.voiceNotify === true, answer: s.voiceAnswer !== false, profile: s.defaultTtsVoice || kv.getItem('lotus.voice.profile') || '' };
  } catch { return { notify: false, answer: true, profile: '' }; }
}

let current: HTMLAudioElement | null = null;
/** Stops anything being spoken. */
export function hush() {
  stopPlayback();
  try { current?.pause(); } catch { /* gone */ }
  current = null;
  try { window.speechSynthesis?.cancel(); } catch { /* none */ }
  if (state === 'speaking') setState('idle');
}

/** Markdown and links read badly aloud; keep the words. */
export function speakable(text: string): string {
  return text.replace(/```[\s\S]*?```/g, ' (code omitted) ').replace(/`([^`]+)`/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>|]+/g, ' ').replace(/https?:\/\/\S+/g, 'a link').replace(/\s+/g, ' ').trim().slice(0, 1500);
}

async function viaVoicebox(text: string, profile: string): Promise<boolean> {
  try {
    if (!(await voicebox.health(800).then(() => true).catch(() => false))) return false;
    const q = await voicebox.speak(text, profile ? { profile } : {});
    const g = await voicebox.waitFor(q.id);
    const a = new Audio(await voicebox.audioUrl(g.id));
    current = a;
    announceWhenPlaying(a, text);
    await new Promise<void>((done) => { a.onended = () => done(); a.onerror = () => done(); void a.play().catch(() => done()); });
    return true;
  } catch { return false; }
}

function viaSystem(text: string): Promise<boolean> {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
  if (!synth) return Promise.resolve(false);
  return new Promise((done) => {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.03;
    u.onstart = () => announceSay(text, sayMs(text) / 1.03);
    u.onend = () => done(true);
    u.onerror = () => done(false);
    synth.speak(u);
  });
}

export async function speak(text: string, profile = voicePrefs().profile): Promise<boolean> {
  const t = speakable(text);
  if (!t) return false;
  hush();
  setState('speaking');
  // 0.18.0: Voicebox voices you made (cloned or described) are Lotus Pro; without it, its default voice.
  const own = proUnlocked() ? profile : '';
  try { return (await viaBuiltin(t)) || (await viaVoicebox(t, own)) || (await viaSystem(t)); } finally { if (state === 'speaking') setState('idle'); }
}

/**
 * Records until a pause after speech (or `maxSec`), then transcribes. Resolves '' when nothing was
 * said. Rejects with a plain message when the mic is blocked or Voicebox isn't running.
 */
export async function listen(o: { maxSec?: number; silenceMs?: number; waitSec?: number; signal?: AbortSignal; /** Mic level 0…1 while listening (voice calls). */ onLevel?: (level: number) => void;
  /** A recording that already heard you start talking (a call interrupted by voice): keep it going. */ resume?: MicRecorder;
  /** Keep Whisper loaded for the next turn (calls). */ warm?: boolean;
  /** 0.40: `resume` is an open mic that hasn't heard you yet (Lotus finished speaking): wait for you to start. */ resumeFresh?: boolean;
  /** 0.40: how long the quiet must last right now (ms); read on every reading, so it can follow what you said. */ endMs?: () => number;
  /** 0.40: a short pause after talking; `snapshot` gives what was said so far without stopping. */ onPause?: (snapshot: () => Promise<Blob>) => void;
  /** 0.40: you started talking again after a pause. */ onResume?: () => void;
  /** 0.40: the words, already read during the last pause (skips reading them again); null to read now. */ transcript?: () => Promise<string | null> | string | null } = {}): Promise<string> {
  const maxSec = o.maxSec ?? 30, silenceMs = o.silenceMs ?? 1300, waitSec = o.waitSec ?? 8;
  const builtin = builtinVoicePrefs();
  const useBuiltin = builtin.on && builtinReady('sherpa') && !!builtin.dictation;
  if (!useBuiltin && !(await voicebox.health(1000).then(() => true).catch(() => false))) {
    throw new Error(builtin.on ? 'Spoken answers need a dictation model. Get Whisper in Settings → Models, or type your answer.' : 'Spoken answers need Voicebox running (it turns speech into text). Start it in Engines, or type your answer.');
  }
  // 0.21.1: the end of your turn is judged against how loud the room is (turnRules.ts), not a fixed level.
  let turn = turnStart(!!o.resume && !o.resumeFresh);
  let pause = pauseStart();
  let resolveStop: () => void = () => undefined;
  const stopNow = new Promise<void>((r) => { resolveStop = r; });
  // A handed-on mic has been open a while: its time limits count from now.
  let t0 = -1;
  const onLevel = (level: number, tRec: number) => {
    if (t0 < 0) t0 = tRec;
    const t = tRec - t0;
    o.onLevel?.(level);
    const r = turnStep(turn, level, t, o.endMs?.() ?? silenceMs);
    turn = r.s;
    const p = pauseStep(pause, turn, t);
    pause = p.p;
    if (p.resumed) o.onResume?.();
    if (p.pause && o.onPause && !r.done) o.onPause(() => rec.snapshot());
    if (r.done || t > maxSec || (!turn.heard && t > waitSec)) resolveStop();
  };
  let rec: MicRecorder;
  if (o.resume?.active) { rec = o.resume; rec.onLevel = onLevel; }
  else {
    if (o.resume) o.resume.cancel();
    turn = turnStart();
    rec = new MicRecorder(onLevel);
    try { await rec.start(); } catch (e) { throw new Error(micErrorMessage(e)); }
  }
  setState('listening');
  // The level callback runs on animation frames, which a hidden window may not get; a timer backs it up.
  const guard = setTimeout(resolveStop, (maxSec + 1) * 1000);
  o.signal?.addEventListener('abort', resolveStop, { once: true });
  await stopNow;
  clearTimeout(guard);
  if (o.signal?.aborted) { rec.cancel(); setState('idle'); return ''; }
  if (!turn.heard) { rec.cancel(); setState('idle'); return ''; }
  setState('transcribing');
  try {
    const r = await rec.stop();
    // 0.40: read during the pause that ended the turn, and nothing was said after it.
    const ready = await Promise.resolve(o.transcript?.()).catch(() => null);
    if (ready != null && ready.trim()) return ready;
    return useBuiltin ? await builtinTranscribe(r.wav, undefined, { warm: o.warm }) : (await voicebox.transcribe(r.wav)).text.trim();
  } finally { setState('idle'); }
}

/** Picks the option an answer most likely means ("the second one", "B", "five days" → "5"). */
export function matchOption(answer: string, options: string[]): string {
  const a = answer.toLowerCase().replace(/[.!?,]/g, ' ').trim();
  if (!options.length || !a) return answer;
  const ord = ['first', 'second', 'third', 'fourth'];
  const byOrd = ord.findIndex((w) => new RegExp(`\\b${w}\\b`).test(a));
  if (byOrd >= 0 && byOrd < options.length) return options[byOrd];
  const letter = /^(?:option\s+)?([abcd])\b/.exec(a)?.[1];
  if (letter) { const i = 'abcd'.indexOf(letter); if (i < options.length) return options[i]; }
  const words: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };
  const norm = (s: string) => s.toLowerCase().split(/\s+/).map((w) => words[w] ?? w).join(' ');
  const hit = options.find((o) => norm(a).includes(norm(o).replace(/[.!?,]/g, '').trim()));
  return hit ?? answer;
}
