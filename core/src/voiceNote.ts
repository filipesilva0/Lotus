// 0.40 "call it from Telegram / Discord": when you send Lotus a voice note from your phone, it answers
// with one too, so a conversation from the phone feels like talking, not typing. Telegram bots can't
// take live calls, so voice notes are the way there; Discord gets real voice messages (the play bubble
// with a waveform), not a file.
//
// The answer is spoken with your Lotus voice (Settings → the voice you picked), then turned into an
// Ogg/Opus voice note with FFmpeg (both apps need that format for a voice bubble).

import { readFileSync, rmSync, statSync } from 'node:fs';

export interface VoiceNote {
  /** The .ogg file (Opus). */
  file: string;
  /** Seconds. */
  duration: number;
  /** Discord's waveform: 256 loudness bytes, base64. */
  waveform: string;
}

/** A WAV file's samples as -1…1 (16-bit or 32-bit float PCM, any channel count; the first channel is used). */
export function wavSamples(bytes: Uint8Array): { samples: Float32Array; rate: number } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let o = 12, rate = 16000, channels = 1, bits = 16, format = 1;
  while (o + 8 <= bytes.length) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === 'fmt ') { format = v.getUint16(o + 8, true); channels = v.getUint16(o + 10, true); rate = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true); }
    if (id === 'data') {
      const end = Math.min(bytes.length, o + 8 + size);
      const step = (bits / 8) * channels;
      const n = Math.floor((end - (o + 8)) / step);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = o + 8 + i * step;
        out[i] = format === 3 && bits === 32 ? v.getFloat32(p, true) : bits === 16 ? v.getInt16(p, true) / 32768 : bits === 8 ? (bytes[p] - 128) / 128 : v.getInt32(p, true) / 2147483648;
      }
      return { samples: out, rate };
    }
    o += 8 + size + (size % 2);
  }
  throw new Error('The WAV file has no sound data');
}

/** Discord's voice-message waveform: `n` loudness values 0…255 (base64), louder parts higher. */
export function waveformOf(samples: Float32Array, n = 256): string {
  const out = new Uint8Array(n);
  if (samples.length) {
    const per = samples.length / n;
    let max = 0;
    const peaks = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let p = 0;
      for (let k = Math.floor(i * per), e = Math.min(samples.length, Math.floor((i + 1) * per)); k < e; k++) p = Math.max(p, Math.abs(samples[k]));
      peaks[i] = p; max = Math.max(max, p);
    }
    for (let i = 0; i < n; i++) out[i] = max ? Math.round((peaks[i] / max) * 255) : 0;
  }
  return Buffer.from(out).toString('base64');
}

/** FFmpeg arguments for a voice note: mono Opus at 48 kHz in Ogg, tuned for speech. */
export const voiceNoteArgs = (wav: string, ogg: string) => ['-y', '-hide_banner', '-loglevel', 'error', '-i', wav, '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', ogg];

/** What is worth saying out loud from a written answer: no links, code or markdown, and not too long. */
export function speakableAnswer(text: string, max = 900): string {
  const t = text.replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]+)`/g, '$1').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '').replace(/^[#>\-*•\d.)\s]+/gm, '').replace(/[*_~]+/g, '').replace(/[|#>]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return (end > max * 0.5 ? cut.slice(0, end + 1) : cut).trim();
}

export interface VoiceNoteDeps {
  /** Speaks text with the user's Lotus voice; the WAV file's path. */
  speak: (text: string, signal: AbortSignal) => Promise<string>;
  /** FFmpeg's path (null when it isn't on this PC). */
  ffmpeg: () => string | null;
  /** Runs a program; rejects when it fails. */
  run: (exe: string, args: string[], signal: AbortSignal) => Promise<void>;
}

/** Speaks `text` and makes a voice note of it. Null when there's nothing to say or no FFmpeg. */
export async function makeVoiceNote(d: VoiceNoteDeps, text: string, signal: AbortSignal): Promise<VoiceNote | null> {
  const say = speakableAnswer(text);
  const ffmpeg = d.ffmpeg();
  if (!say || !ffmpeg) return null;
  const wav = await d.speak(say, signal);
  try {
    const { samples, rate } = wavSamples(new Uint8Array(readFileSync(wav)));
    const ogg = wav.replace(/\.wav$/i, '') + '.ogg';
    await d.run(ffmpeg, voiceNoteArgs(wav, ogg), signal);
    if (!statSync(ogg).size) throw new Error('FFmpeg made an empty voice note');
    return { file: ogg, duration: Math.max(1, Math.round((samples.length / rate) * 10) / 10), waveform: waveformOf(samples) };
  } finally { rmSync(wav, { force: true }); }
}
