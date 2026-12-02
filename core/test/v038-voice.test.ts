// 0.38 (critique #9): describe-a-voice quietly swapped the accent; the first word of short clips was lost.
import { describe, expect, test } from 'bun:test';
import { designVoice } from '../../src/voice/studio2';
import type { VoiceOption } from '../../src/voice/studio';
import { padSilence } from '../src/engines/sttServer';
import { LIBRARY } from '../../src/models/library';

const opt = (id: string, name: string): VoiceOption => ({ id, name, detail: 'Piper', mine: false, ready: true, model: id, speaker: 0 });
const catalog = LIBRARY.filter((e) => e.kind === 'voice' && e.builtin).map((e) => ({ id: e.id, title: e.title }));

describe('describe a voice', () => {
  test('a Brazilian voice asked for, only a European one here: says so and offers the Brazilian voice', () => {
    const d = designVoice('Friendly Brazilian woman', [opt('tugao', 'Tugão (European Portuguese)'), opt('alba', 'Alba (British English)')], catalog)!;
    expect(d.base.id).toBe('tugao');
    expect(d.missing.join(' ')).toMatch(/Brazilian Portuguese/);
    expect(d.get?.id).toBe('piper-pt-br-faber');
  });
  test('nothing missing: no download offered', () => {
    const d = designVoice('Warm older man, slow, British', [opt('alan', 'Alan (British English)')], catalog)!;
    expect(d.get).toBeUndefined();
  });
});

describe('speech to text', () => {
  test('short clips get a little silence around them; long recordings are left alone', () => {
    const w = { rate: 16000, samples: new Float32Array(32000).fill(0.5) };
    const p = padSilence(w);
    expect(p.samples.length).toBe(32000 + 12800);
    expect(p.samples[0]).toBe(0);
    expect(p.samples[6400]).toBe(0.5);
    const long = { rate: 16000, samples: new Float32Array(16000 * 200) };
    expect(padSilence(long)).toBe(long);
  });
  test('Kokoro says how many voices it really has', () => {
    const k = LIBRARY.find((e) => e.id === 'kokoro')!;
    expect(k.blurb).toMatch(/28/);
    expect(k.voice?.speakers?.length).toBe(28);
  });
});
