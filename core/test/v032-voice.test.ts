// 0.32.0 Voice studio 2: how a voice delivers its words (moods, energy, tags), voices from a description,
// personalities, the same clone in any language, audiobooks (chapters, WAVs joined without decoding),
// stories written by the chat model and cast from the voices here, who said what (speaker turns from
// sherpa-onnx, with a stand-in program, and with the real one when LOTUS_REAL_SHERPA points at it), the
// new effects, and the one list of voice engines sized for every kind of PC.

import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  canSpeakIn, castVoices, chapterMarks, concatWavs, deliveryChunks, deliveryShape, designVoice, engineFit, hasDeliveryTags, isLongText, isNeutral,
  parseCast, parseTurns, personaFor, planDelivery, PERSONALITIES, recordingTip, speakerStats, speakerText, splitChapters, stackEffects, storyPrompt,
  toSrtSpeakers, toVtt, traitsOf, turnParts, VOICE_ENGINES, voiceLanguages, wavInfo, wavSeconds,
} from '../../src/voice/studio2';
import { EFFECT_PRESETS, NO_EFFECTS, presetOf, voiceOptions, withEffects, type MyVoice, type VoiceModel, type VoiceOption } from '../../src/voice/studio';
import { duckSpans } from '../../src/voice/studio2';
import { VOICE_TOOLS, VOICE_TOOL_IDS, SPEAKER_TOOLS_MB } from '../../src/voice/tools';
import { licenceUse } from '../../src/models/library';
import { Builtins } from '../src/engines/manager';
import { builtinRpc } from '../src/engines/rpc';
import { openDb } from '../src/db';

const dirs: string[] = [];
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v032-${tag}-`)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } } });

/** The voices a PC with Kokoro and a few Piper voices would list. */
const KOKORO = ['af_heart', 'am_adam', 'bf_emma', 'bm_george', 'am_michael', 'af_bella'];
const MODELS: VoiceModel[] = [
  { id: 'kokoro', title: 'Kokoro', speakers: KOKORO.map((name, id) => ({ id, name })), clones: false, needsReferenceText: false },
  { id: 'piper-pt-br-faber', title: 'Piper · Faber (Brazilian Portuguese)', speakers: [], clones: false, needsReferenceText: false },
  { id: 'piper-pt-pt-dii-high', title: 'Piper · Dii (European Portuguese)', speakers: [], clones: false, needsReferenceText: false },
  { id: 'piper-es-es-davefx-medium', title: 'Piper · Davefx (Spanish, Spain)', speakers: [], clones: false, needsReferenceText: false },
  { id: 'pocket-tts', title: 'PocketTTS (voice cloning)', speakers: [], clones: true, needsReferenceText: false },
];
const MINE: MyVoice[] = [{ id: 'voice-1', name: 'Grandpa', model: 'pocket-tts', reference: 'Audio/x.wav', created: 1, personality: 'A kind old sailor.', delivery: { mood: 'calm' } }];
const OPTIONS: VoiceOption[] = voiceOptions(MODELS, MINE);
const byName = (n: string) => OPTIONS.find((o) => o.name.startsWith(n))!;

describe('delivery: moods, energy and tags', () => {
  test('natural changes nothing; moods change pace, pitch and tone; energy adds on top', () => {
    expect(deliveryShape({ mood: 'neutral' })).toEqual({ speed: 1, pitch: 0, fx: {} });
    expect(isNeutral(null)).toBe(true);
    expect(isNeutral({ mood: 'neutral', energy: 0.3 })).toBe(false);
    const sad = deliveryShape({ mood: 'sad', amount: 1 });
    expect(sad.speed).toBeLessThan(0.9);
    expect(sad.pitch).toBeLessThan(0);
    expect(sad.fx.volume).toBeLessThan(0);
    const excited = deliveryShape({ mood: 'excited', amount: 1 });
    expect(excited.speed).toBeGreaterThan(1.1);
    expect(excited.pitch).toBeGreaterThan(0);
    // Half the amount, half the change.
    expect(deliveryShape({ mood: 'sad', amount: 0.5 }).fx.volume).toBe(-1.5);
    const lively = deliveryShape({ mood: 'neutral', energy: 1 });
    expect(lively.speed).toBe(1.08);
    expect(lively.fx.volume).toBe(2);
    // Whispers are quiet and breathy.
    expect(deliveryShape({ mood: 'whisper', amount: 1 }).fx).toMatchObject({ volume: -7, air: 0.7 });
  });

  test('tags in the text split it into parts with their own mood, pace and pauses', () => {
    const parts = planDelivery('Hello there. [pause] [whisper] Can you hear me? [normal] Good! [pause 2s] [laugh] Bye.');
    expect(parts.map((p) => p.text)).toEqual(['Hello there.', 'Can you hear me?', 'Good!', 'Ha ha!', 'Bye.']);
    expect(parts[0].pause).toBe(0.8);
    expect(parts[1].fx.volume).toBeLessThan(-4); // whispered
    expect(parts[2].fx).toEqual({}); // back to normal
    expect(parts[2].pause).toBe(2);
    expect(planDelivery('[long pause] Once upon a time')[0]).toMatchObject({ text: '', pause: 2 });
    // Unknown brackets are read as written; [slow] slows down until [normal].
    expect(planDelivery('See [Note 1] for more.').map((p) => p.text)).toEqual(['See [Note 1] for more.']);
    const slow = planDelivery('[slow] One two. [fast] Three four.');
    expect(slow.map((p) => p.speed)).toEqual([0.85, 1.15]);
    expect(hasDeliveryTags('Plain text, nothing special.')).toBe(false);
    expect(hasDeliveryTags('Wait [pause] now')).toBe(true);
    expect(hasDeliveryTags('[sigh]')).toBe(true);
    // A mood for the whole text applies to every part.
    expect(planDelivery('One. [pause] Two.', { mood: 'sad', amount: 1 }).every((p) => p.speed < 0.9)).toBe(true);
  });

  test('long parts are cut in sentences and keep their pause at the end', () => {
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i + 1} is here.`).join(' ');
    const c = deliveryChunks(planDelivery(`${long} [pause 3s] End.`), 200);
    expect(c.length).toBeGreaterThan(3);
    expect(c.every((p) => p.text.length <= 200)).toBe(true);
    expect(c[c.length - 2].pause).toBe(3);
    expect(c[0].pause).toBe(0.25);
  });

  test('effects stack: volumes add, amounts keep the larger', () => {
    expect(stackEffects({ volume: -2, room: 0.2 }, { volume: 3, room: 0.1, band: 'phone' })).toEqual({ volume: 1, room: 0.2, band: 'phone' });
  });
});

describe('voice from a description', () => {
  test('traits come from Kokoro speaker names and Piper model titles', () => {
    expect(traitsOf(byName('Heart'))).toEqual({ gender: 'f', lang: 'en', accent: 'us' });
    expect(traitsOf(byName('George'))).toEqual({ gender: 'm', lang: 'en', accent: 'uk' });
    expect(traitsOf(byName('Faber'))).toEqual({ gender: 'm', lang: 'pt', accent: 'br' });
    expect(traitsOf(byName('Dii'))).toEqual({ gender: 'f', lang: 'pt', accent: 'pt' });
  });

  test('“warm older man, slow, British” starts from a British man and is lower, slower and warmer', () => {
    const d = designVoice('Warm older man, slow, British', OPTIONS)!;
    expect(traitsOf(d.base)).toMatchObject({ gender: 'm', accent: 'uk' });
    expect(d.speed).toBeLessThan(0.85);
    expect(d.effects.pitch).toBeLessThan(0);
    expect(d.effects.bass).toBeGreaterThan(0);
    expect(d.missing).toEqual([]);
    expect(d.why.join(' ')).toContain('older');
  });

  test('languages, women, moods and effects are matched; what is missing is said', () => {
    const br = designVoice('friendly Brazilian voice', OPTIONS)!;
    expect(traitsOf(br.base).accent).toBe('br');
    expect(br.delivery.mood).toBe('happy');
    const woman = designVoice('a calm woman narrator for a documentary', OPTIONS)!;
    expect(traitsOf(woman.base).gender).toBe('f');
    expect(woman.delivery.mood).toBe('calm');
    expect(woman.effects.compress).toBeGreaterThan(0);
    expect(designVoice('spooky ghost whispering in a big hall', OPTIONS)!.effects.chorus).toBeGreaterThan(0);
    expect(designVoice('raspy pirate', OPTIONS)!.effects.drive).toBeGreaterThan(0);
    // No French voice here: Lotus says so instead of pretending.
    const fr = designVoice('a French woman', OPTIONS)!;
    expect(fr.missing.length).toBeGreaterThan(0);
    // A Spanish man exists only as Davefx.
    expect(designVoice('Spanish man', OPTIONS)!.base.name).toContain('Davefx');
    // Copied voices are never the starting point, and the same words always give the same voice.
    expect(designVoice('deep voice', OPTIONS)!.base.mine).toBe(false);
    expect(designVoice('cheerful young woman', OPTIONS)!.base.id).toBe(designVoice('cheerful young woman', OPTIONS)!.base.id);
    expect(designVoice('anything', [])).toBeNull();
  });
});

describe('personalities and languages', () => {
  test('a voice keeps its personality, delivery and language, and calls use the personality first', () => {
    const g = OPTIONS.find((o) => o.id === 'voice-1')!;
    expect(g.personality).toBe('A kind old sailor.');
    expect(g.delivery).toEqual({ mood: 'calm' });
    expect(personaFor({ personality: g.personality, persona: 'Always answer in Portuguese.' })).toBe('A kind old sailor.\n\nAlso follow these instructions from the user:\nAlways answer in Portuguese.');
    expect(personaFor({ personality: '', persona: 'Be brief.' })).toBe('Be brief.');
    expect(personaFor({})).toBeUndefined();
    expect(PERSONALITIES.length).toBeGreaterThanOrEqual(5);
    expect(PERSONALITIES.every((p) => p.persona.length > 30 && p.delivery.mood !== 'neutral')).toBe(true);
  });

  test('which languages each voice can speak, for “same voice, any language”', () => {
    expect(voiceLanguages('gptsovits')).toEqual(['English', 'Chinese', 'Japanese', 'Korean', 'Cantonese']);
    expect(voiceLanguages('zipvoice')).toEqual(['English', 'Chinese']);
    expect(voiceLanguages('piper-pt-br-faber', 'Piper · Faber (Brazilian Portuguese)')).toEqual(['Portuguese']);
    expect(canSpeakIn('gptsovits', '', 'Japanese')).toBe(true);
    expect(canSpeakIn('kokoro', 'Kokoro', 'Portuguese (Brazil)')).toBe(false);
    expect(canSpeakIn('piper-pt-br-faber', 'Piper · Faber (Brazilian Portuguese)', 'Portuguese (Brazil)')).toBe(true);
  });
});

/** A 16-bit mono PCM WAV of `n` samples at `rate`, with an extra chunk before the sound like Lotus's tag. */
function wav(n: number, rate = 24000, value = 1000, extra = true): Uint8Array {
  const tag = extra ? 8 + 10 : 0;
  const b = new Uint8Array(44 + tag + n * 2);
  const v = new DataView(b.buffer);
  const w = (o: number, s: string) => { for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i); };
  w(0, 'RIFF'); v.setUint32(4, 36 + tag + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  let at = 36;
  if (extra) { w(at, 'LIST'); v.setUint32(at + 4, 10, true); w(at + 8, 'INFO'); at += 18; }
  w(at, 'data'); v.setUint32(at + 4, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(at + 8 + i * 2, value, true);
  return b;
}

describe('audiobooks', () => {
  test('chapters come from headings and “Chapter” lines; a long plain text is cut into parts', () => {
    const book = 'My Book\n\n# Chapter One\nIt began.\n\nMore text.\n\n## The Storm\nRain fell.\n\nCapítulo 3\nFim.';
    const c = splitChapters(book);
    expect(c.map((x) => x.title)).toEqual(['Opening', 'Chapter One', 'The Storm', 'Capítulo 3']);
    expect(c[1].text).toBe('It began.\n\nMore text.');
    const plain = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`).join('\n\n');
    const parts = splitChapters(plain, { partChars: 4000 });
    expect(parts.length).toBeGreaterThan(3);
    expect(parts[0].title).toBe('Part 1');
    expect(parts.every((p) => p.text.length <= 4400)).toBe(true);
    expect(splitChapters('Short note.')).toEqual([{ title: 'Part 1', text: 'Short note.' }]);
    expect(isLongText(book)).toBe(true);
    expect(isLongText('Hello.')).toBe(false);
  });

  test('WAV parts are joined without decoding, with silence between, and the chapter list adds up', () => {
    const a = wav(24000), b = wav(12000);
    expect(wavInfo(a)).toMatchObject({ rate: 24000, channels: 1, bits: 16, dataLen: 48000 });
    const j = concatWavs([a, b], 0.5);
    expect(wavInfo(j)!.dataLen).toBe((24000 + 12000 + 12000) * 2);
    expect(wavSeconds(j)).toBe(2);
    // The silence is real silence, and the sound around it is kept.
    const info = wavInfo(j)!;
    const v = new DataView(j.buffer, j.byteOffset);
    expect(v.getInt16(info.dataAt + 10, true)).toBe(1000);
    expect(v.getInt16(info.dataAt + 24000 * 2 + 100, true)).toBe(0);
    expect(() => concatWavs([a, wav(100, 16000)])).toThrow(/different voices/);
    expect(chapterMarks([{ title: 'One', seconds: 59.5 }, { title: 'Two', seconds: 3600 }, { title: 'Three', seconds: 1 }], 0.5)).toBe('0:00 One\n1:00 Two\n1:01:00 Three');
  });
});

describe('stories written by the chat model', () => {
  test('the prompt asks for a cast line and speaker lines; the cast is read and voices are picked', () => {
    const p = storyPrompt({ idea: 'two friends find a map', speakers: 2, length: 'short', language: 'Portuguese' });
    expect(p).toContain('CAST:');
    expect(p).toContain('8 to 12');
    expect(p).toContain('Portuguese');
    const reply = '**CAST: Narrator=any, Ana=female, Leo=male**\nNarrator: It was late.\nAna: Look! [whisper] A map.\nLeo: Let me see.';
    const { cast, script } = parseCast(reply);
    expect(cast).toEqual({ Narrator: 'any', Ana: 'f', Leo: 'm' });
    expect(script.split('\n')).toHaveLength(3);
    const picked = castVoices(['Narrator', 'Ana', 'Leo'], cast, OPTIONS.filter((o) => !o.mine), { narrator: byName('George').id });
    expect(picked.Narrator).toBe(byName('George').id);
    expect(traitsOf(OPTIONS.find((o) => o.id === picked.Ana)!).gender).toBe('f');
    expect(traitsOf(OPTIONS.find((o) => o.id === picked.Leo)!).gender).toBe('m');
    expect(new Set(Object.values(picked)).size).toBe(3);
    // One voice only: everyone gets it rather than nothing.
    expect(castVoices(['A', 'B'], {}, [byName('Heart')])).toEqual({ A: byName('Heart').id, B: byName('Heart').id });
  });

  test('music dips under speech once per stretch of talking, not between every line', () => {
    expect(duckSpans([{ start: 0, end: 2 }, { start: 2.3, end: 4 }, { start: 8, end: 9 }])).toEqual([{ start: 0, end: 4 }, { start: 8, end: 9 }]);
  });
});

describe('who said what', () => {
  test('sherpa-onnx turns are read, tidied and cut to what Whisper can hear', () => {
    const turns = parseTurns('Started\n0.031 -- 8.536 speaker_01\n8.536 -- 15.573 speaker_00\n15.573 -- 75.000 speaker_01\n75.1 -- 75.3 speaker_00\nElapsed seconds: 2');
    expect(turns).toHaveLength(4);
    const parts = turnParts(turns);
    // Speakers are numbered in the order they first talk; a 0.2 s blip is folded into the turn before.
    expect(parts.map((p) => p.speaker)).toEqual([1, 2, 1, 1, 1]);
    expect(parts.every((p) => p.end - p.start <= 28.01)).toBe(true);
    expect(parts[parts.length - 1].end).toBe(75.3);
    // Two turns of the same speaker close together become one.
    expect(turnParts([{ start: 0, end: 3, speaker: 0 }, { start: 3.5, end: 6, speaker: 0 }])).toEqual([{ start: 0, end: 6, speaker: 1 }]);
  });

  test('transcripts, subtitles and names show who said what', () => {
    const segs = [{ start: 0, end: 4, text: 'Hello.', speaker: 1 }, { start: 4, end: 6, text: 'How are you?', speaker: 1 }, { start: 6, end: 9, text: 'Fine, thanks.', speaker: 2 }];
    expect(speakerText(segs)).toBe('Speaker 1: Hello. How are you?\n\nSpeaker 2: Fine, thanks.');
    expect(speakerText(segs, { 1: 'Ana' }, true)).toBe('[0:00] Ana: Hello.\n[0:04] Ana: How are you?\n[0:06] Speaker 2: Fine, thanks.');
    expect(toSrtSpeakers(segs, { 2: 'Leo' })).toContain('00:00:06,000 --> 00:00:09,000\nLeo: Fine, thanks.');
    expect(toVtt(segs, { 1: 'Ana' })).toStartWith('WEBVTT\n\n00:00:00.000 --> 00:00:04.000\n<v Ana>Hello.');
    expect(toVtt([{ start: 0, end: 1, text: 'Hi' }])).toBe('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHi\n');
    expect(speakerStats(segs)).toEqual([{ speaker: 1, seconds: 6 }, { speaker: 2, seconds: 3 }]);
  });

  test('the speaker finder models allow selling and are small', () => {
    for (const id of VOICE_TOOL_IDS) expect(licenceUse(VOICE_TOOLS[id].licence)).toBe('open');
    expect(SPEAKER_TOOLS_MB).toBeLessThan(60);
    expect(VOICE_TOOLS['speaker-seg'].urls[0]).toStartWith('https://github.com/k2-fsa/sherpa-onnx/releases/download/');
  });

  const FAKES = resolve(import.meta.dir, 'fake-engines');
  test.skipIf(process.platform === 'win32')('the core downloads the two models once and runs the speaker finder', async () => {
    const studio = tmp('studio');
    const bin = join(studio, 'Engines', 'sherpa-onnx', 'v1.13.8', 'bin');
    mkdirSync(bin, { recursive: true });
    const log = join(studio, 'diarize.args');
    const sh = (target: string, env = '') => `#!/bin/sh\n${env}exec "${process.execPath}" "${join(FAKES, target)}" "$@"\n`;
    for (const [n, body] of [['sherpa-onnx-offline', sh('fake-sherpa.ts', 'FAKE_MODE=stt ')], ['sherpa-onnx-offline-tts', sh('fake-sherpa.ts', 'FAKE_MODE=tts ')], ['sherpa-onnx-offline-speaker-diarization', sh('fake-diarize.ts', `FAKE_LOG="${log}" `)]]) { writeFileSync(join(bin, n), body); chmodSync(join(bin, n), 0o755); }
    writeFileSync(join(studio, 'Engines', 'builtin.json'), JSON.stringify({ sherpa: { tag: 'v1.13.8', flavour: 'cpu', dir: join(studio, 'Engines', 'sherpa-onnx', 'v1.13.8'), exes: { 'sherpa-onnx-offline': join(bin, 'sherpa-onnx-offline'), 'sherpa-onnx-offline-tts': join(bin, 'sherpa-onnx-offline-tts') }, installedAt: 1 } }));
    // The segmentation model comes in an archive like sherpa-onnx's; the voice-print model is one file.
    const src = join(studio, 'src', 'sherpa-onnx-pyannote-segmentation-3-0');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'model.int8.onnx'), 'SEG'); writeFileSync(join(src, 'model.onnx'), 'BIG');
    const tarball = join(studio, 'seg.tar.bz2');
    expect(Bun.spawnSync(['tar', '-cjf', tarball, '-C', join(studio, 'src'), 'sherpa-onnx-pyannote-segmentation-3-0']).exitCode).toBe(0);
    const hits: string[] = [];
    const fetchFn = (async (url: string | URL | Request) => {
      const u = String(url instanceof Request ? url.url : url);
      hits.push(u);
      if (u.endsWith('sherpa-onnx-pyannote-segmentation-3-0.tar.bz2')) return new Response(readFileSync(tarball));
      if (u.endsWith('3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx')) return new Response('EMB');
      return new Response('nf', { status: 404 });
    }) as typeof fetch;
    const kv: Record<string, string> = {};
    const b = new Builtins({ studio, broadcast: () => undefined, kvGet: (k) => kv[k] ?? null, kvSet: (k, v) => { kv[k] = v; }, fetch: fetchFn, machine: async () => ({ os: 'linux', arch: 'x64', gpu: 'none', gpuName: '', vramGb: 0, unified: false, ramGb: 8 }) as never });
    const db = openDb(join(studio, 'db'));
    const events: Record<string, unknown>[] = [];
    const rpc = async (method: string, a: Record<string, unknown> = {}) => (await builtinRpc(b, db, studio, method, a, (e) => events.push(e as Record<string, unknown>))).value as any; // eslint-disable-line @typescript-eslint/no-explicit-any

    expect(await rpc('voice_tools')).toEqual({ 'speaker-seg': { have: false, bytes: 0 }, 'speaker-emb': { have: false, bytes: 0 } });
    mkdirSync(join(studio, 'Audio'), { recursive: true });
    writeFileSync(join(studio, 'Audio', 'rec.wav'), wav(16000, 16000, 0, false));
    const r = await rpc('stt_speakers', { path: 'Audio/rec.wav', genId: 'g1' });
    expect(r.turns).toEqual([{ start: 0.031, end: 8.536, speaker: 1 }, { start: 8.536, end: 15.573, speaker: 0 }, { start: 15.573, end: 24.061, speaker: 1 }]);
    const args = JSON.parse(readFileSync(log, 'utf8')) as string[];
    expect(args).toContain('--clustering.cluster-threshold=0.9');
    expect(args.find((x) => x.startsWith('--segmentation.pyannote-model='))).toEndWith(join('voice', 'speakers', 'segmentation.int8.onnx'));
    expect(readFileSync(join(studio, 'Models', 'voice', 'speakers', 'segmentation.int8.onnx'), 'utf8')).toBe('SEG'); // only the small model is kept
    expect(existsSync(join(studio, 'Audio', 'rec.wav'))).toBe(false); // the recording is deleted after
    expect(events.some((e) => e.type === 'voice-tool' && e.genId === 'g1')).toBe(true);
    // A known number of people; the models aren't downloaded again.
    writeFileSync(join(studio, 'Audio', 'rec2.wav'), wav(16000, 16000, 0, false));
    const before = hits.length;
    await rpc('stt_speakers', { path: 'Audio/rec2.wav', speakers: 3 });
    expect(hits.length).toBe(before);
    expect(JSON.parse(readFileSync(log, 'utf8'))).toContain('--clustering.num-clusters=3');
    // An older sherpa-onnx without the speaker finder says what to do.
    rmSync(join(bin, 'sherpa-onnx-offline-speaker-diarization'));
    writeFileSync(join(studio, 'Audio', 'rec3.wav'), wav(16000, 16000, 0, false));
    await expect(rpc('stt_speakers', { path: 'Audio/rec3.wav' })).rejects.toThrow(/Update it in Settings/);
  });

  // With LOTUS_REAL_SHERPA=<folder with bin/, the two models and a two-voice mix.wav> the real program is run.
  const real = process.env.LOTUS_REAL_SHERPA;
  test.skipIf(!real)('the real speaker finder tells two voices apart', () => {
    const p = Bun.spawnSync([join(real!, 'bin', 'sherpa-onnx-offline-speaker-diarization'), `--segmentation.pyannote-model=${join(real!, 'segmentation.int8.onnx')}`, `--embedding.model=${join(real!, 'campplus.onnx')}`, '--clustering.cluster-threshold=0.9', join(real!, 'mix.wav')]);
    const parts = turnParts(parseTurns(p.stdout.toString()));
    expect(parts.map((x) => x.speaker)).toEqual([1, 2, 1]);
  });
});

describe('effects and engines', () => {
  test('the new effects are off by default, old saved effects still read, and every preset is its own sound', () => {
    expect(NO_EFFECTS).toMatchObject({ compress: 0, drive: 0, chorus: 0, air: 0, tremble: 0 });
    expect(withEffects({ room: 0.2 } as never)).toMatchObject({ room: 0.2, compress: 0, air: 0 });
    expect(EFFECT_PRESETS.length).toBeGreaterThanOrEqual(17);
    for (const p of EFFECT_PRESETS) expect(presetOf(p.fx)).toBe(p.id);
  });

  test('one list of engines, each sized for the PC it runs on', () => {
    expect(VOICE_ENGINES.map((e) => e.id)).toEqual(['kokoro', 'piper', 'pocket-tts', 'zipvoice', 'zonos3-mini', 'gptsovits', 'voicebox', 'system']);
    for (const e of VOICE_ENGINES) expect(licenceUse(e.licence)).not.toBe('non-commercial');
    const gsv = VOICE_ENGINES.find((e) => e.id === 'gptsovits')!;
    const kokoro = VOICE_ENGINES[0];
    const pc = (gpu: string, vramGb: number, ramGb = 16, os = 'windows') => ({ gpu, vramGb, ramGb, os });
    expect(engineFit(kokoro, pc('none', 0, 4)).fits).toBe('yes');
    expect(engineFit(gsv, pc('nvidia', 8)).fits).toBe('yes');
    expect(engineFit(gsv, pc('none', 0, 16)).fits).toBe('slow');
    expect(engineFit(gsv, pc('none', 0, 8)).fits).toBe('no');
    expect(engineFit(gsv, pc('apple', 16, 16, 'macos')).fits).toBe('slow'); // set it up yourself on a Mac
    expect(engineFit(VOICE_ENGINES.find((e) => e.id === 'voicebox')!, pc('apple', 16, 16, 'macos')).fits).toBe('yes');
  });

  test('recording advice follows the mic level and length', () => {
    expect(recordingTip(0.5, 0.5)).toMatch(/ready/);
    expect(recordingTip(0.95, 3)).toMatch(/too loud/);
    expect(recordingTip(0.01, 3)).toMatch(/Too quiet/);
    expect(recordingTip(0.4, 8)).toMatch(/enough/);
    expect(recordingTip(0.4, 18)).toMatch(/Stop/);
  });
});
