// Live captions on the island (0.25): the words of the music playing (lyrics, "listen" mode) and the
// live transcript of a call. The app shell listens to this PC's sound and/or the microphone
// (src-tauri/src/audiotap.rs); every few seconds what was heard goes to Lotus's own Whisper and comes
// back as lines for the teleprompter. All on this PC; nothing is saved unless you keep the transcript.
//
// Made for every PC: Whisper runs on whatever the PC has (graphics card or processor, the model picked
// in Settings → Models). The wait between pieces grows when Whisper is slow on this PC, so it never
// falls behind: a slow PC shows longer lines a little later instead of a growing delay.

import { invokeNative } from '../lib/bus';
import { rpc } from '../lib/core';
import { builtinTranscribe, builtinVoicePrefs } from '../voice/voice';
import { wavOf } from '../voice/stt';
import { cleanCaption, type Who } from './teleprompter';

export type TapSource = 'system' | 'mic';
import { RATE, loudness, nextWait, QUIET, toFloat } from './liveRules';

export interface LiveOptions {
  sources: TapSource[];
  /** Normal length of a piece (ms): ~4 s for lyrics, ~5 s for calls. */
  pieceMs: number;
  onLine: (text: string, who: Who) => void;
  onError: (message: string) => void;
}

/** Can Lotus write down speech here? A plain reason when not. */
export function captionsBlocked(): string | null {
  const p = builtinVoicePrefs();
  if (!p.on) return 'Live captions use Lotus\'s own Whisper. Switch Voice to Lotus in Settings → Engines.';
  if (!p.dictation) return 'Live captions need a Whisper model. Get one in Settings → Models.';
  return null;
}

/** Starts listening; returns stop(). */
export function startLive(o: LiveOptions): () => void {
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const who = (s: TapSource): Who => (o.sources.length === 1 && s === 'system' ? 'song' : s === 'mic' ? 'you' : 'them');
  const blocked = captionsBlocked();
  if (blocked) { o.onError(blocked); return () => undefined; }
  const p = builtinVoicePrefs();
  void rpc('stt_warm', { model: p.dictation, language: p.language || undefined }).catch(() => undefined);

  const round = async () => {
    if (!alive) return;
    const t0 = Date.now();
    for (const s of o.sources) {
      if (!alive) return;
      const raw = await invokeNative<ArrayBuffer>('audio_tap_take', { source: s }).catch(() => undefined);
      if (!raw || !(raw instanceof ArrayBuffer)) continue;
      const f = toFloat(raw);
      if (f.length < RATE / 2 || loudness(f) < QUIET) continue;
      try {
        const text = cleanCaption(await builtinTranscribe(wavOf(f, RATE), undefined, { warm: true }));
        if (alive && text) o.onLine(text, who(s));
      } catch (e) {
        if (alive) { o.onError((e as Error).message); alive = false; void invokeNative('audio_tap_stop').catch(() => undefined); return; }
      }
    }
    if (alive) timer = setTimeout(() => void round(), Math.max(400, nextWait(o.pieceMs, Date.now() - t0) - (Date.now() - t0)));
  };

  void invokeNative('audio_tap_start', { sources: o.sources })
    .then(() => { if (alive) timer = setTimeout(() => void round(), o.pieceMs); else void invokeNative('audio_tap_stop'); })
    .catch((e) => { if (alive) { alive = false; o.onError(typeof e === 'string' ? e : (e as Error).message ?? String(e)); } });

  return () => {
    alive = false;
    clearTimeout(timer);
    void invokeNative('audio_tap_stop').catch(() => undefined);
  };
}
