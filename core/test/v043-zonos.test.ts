// 0.43: ZONOS3-Mini voices (Zyphra) on Lotus's own build of its C++ server.
import { describe, expect, test } from 'bun:test';
import { pickAssets, pickRelease, releaseAccepted, ZONOS3_TAG, type Asset, type Release } from '../src/engines/assets';
import { pickSpeakerId, zonosFailure, zonosLang, zonosRequest, zonosSpeakerId, Zonos } from '../src/engines/zonos';
import { ZONOS_SPEAKERS, ZONOS_VOICE_FILES, zonosVoiceLang, zonosVoiceName } from '../../src/voice/zonosVoices';
import { builtinEngineOf, entryById } from '../../src/models/library';

const asset = (name: string): Asset => ({ name, url: `https://example.test/${name}`, size: 100 });
const ZIPS = [asset('zonos3-aaa1a98-win-cuda12-x64.zip'), asset('zonos3-aaa1a98-win-cpu-x64.zip')];

describe('the engine build', () => {
  test('CUDA on NVIDIA Windows PCs, the processor build elsewhere on Windows, nothing on Macs', () => {
    expect(pickAssets('zonos', ZIPS, { os: 'windows', arch: 'x64', gpu: 'nvidia' })?.flavour).toBe('NVIDIA (CUDA 12)');
    expect(pickAssets('zonos', ZIPS, { os: 'windows', arch: 'x64', gpu: 'amd' })?.main.name).toBe('zonos3-aaa1a98-win-cpu-x64.zip');
    expect(pickAssets('zonos', ZIPS, { os: 'macos', arch: 'arm64', gpu: 'apple' })).toBeNull();
  });
  test('only zonos3-* releases of the Lotus repo count (the app releases share it)', () => {
    const rels: Release[] = [{ tag: 'v0.43.0', assets: [asset('Lotus_0.43.0_x64_en-US.msi')] }, { tag: ZONOS3_TAG, assets: ZIPS }];
    expect(releaseAccepted('zonos', 'v0.43.0')).toBe(false);
    expect(pickRelease('zonos', rels, { os: 'windows', arch: 'x64', gpu: 'nvidia' })?.release.tag).toBe(ZONOS3_TAG);
  });
});

describe('requests', () => {
  test('languages map to ZONOS3 codes', () => {
    expect(zonosLang('pt')).toBe('pt_br');
    expect(zonosLang('Portuguese')).toBe('pt_br');
    expect(zonosLang('en-GB')).toBe('en_gb');
    expect(zonosLang('zh')).toBe('cmn');
    expect(zonosLang('')).toBe('en_us');
    expect(zonosLang('xx')).toBe('en_us');
  });
  test('a default voice is sent by id, a recording as base64, speed as a speaking rate', () => {
    const a = zonosRequest({ text: 'Olá', language: 'pt', speakerId: 'default_1', seed: 7 });
    expect(a).toEqual({ text: 'Olá', stream: false, format: 'wav', language: 'pt_br', seed: 7, speaker_embedding_id: 'default_1' });
    const b = zonosRequest({ text: 'Hi', referenceB64: 'AAAA', referenceName: 'me.wav', speed: 1.5, seed: 1 });
    expect(b.speaker_audio_base64).toBe('AAAA');
    expect(b.speaker_mode).toBe('embedding');
    expect(b.speaker_embedding_id).toBeUndefined();
    expect(b.condition_values).toEqual({ speaking_rate: 21 });
  });
  test('the server’s speaker list is matched by file name, else the README rule', () => {
    const file = 'Portuguese/Leonor_pt_F_1.wav';
    expect(pickSpeakerId([{ id: 'default_x', label: 'Thiago_pt_M_1' }, { id: 'default_y', original_name: 'Leonor_pt_F_1.wav' }], file)).toBe('default_y');
    expect(pickSpeakerId([], file)).toBe(zonosSpeakerId(file));
    expect(zonosSpeakerId(file)).toMatch(/^default_[0-9a-f]{16}$/);
  });
  test('errors read plainly', () => {
    expect(zonosFailure('ggml_backend_cuda_buffer_type_alloc_buffer: allocating 900 MiB failed: out of memory')).toMatch(/ran out of memory/);
    expect(zonosFailure('zonos3: backbone-ptq.gguf lacks zonos3.text_tokenizer_spec and is refused: re-download')).toMatch(/download it again/);
  });
});

describe('voices', () => {
  test('27 default voices with plain names and their language', () => {
    expect(ZONOS_VOICE_FILES.length).toBe(27);
    expect(ZONOS_SPEAKERS[9]).toEqual({ id: 9, name: 'Leonor · Brazilian Portuguese, female' });
    expect(zonosVoiceName('English/Imogen_en-British_F_1.wav')).toBe('Imogen · English (British), female');
    expect(zonosVoiceLang('Mandarin Chinese/Meilin_zh-energetic_F_1.wav')).toBe('zh');
    expect(zonosVoiceName(ZONOS_VOICE_FILES[26])).toBe('Wyatt · English (American), male');
  });
  test('the catalog entry runs on the zonos engine and lists the voices', () => {
    const e = entryById('zonos3-mini')!;
    expect(builtinEngineOf(e)).toBe('zonos');
    expect(e.voice?.clones).toBe(true);
    expect(e.voice?.speakers?.length).toBe(27);
    expect(e.builtin?.files?.some((f) => f.hfFolder?.folder === 'gguf/voices')).toBe(true);
  });
});

describe('the server', () => {
  test('starts the server with the backbone and default voices, speaks and returns the WAV', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'zonos-'));
    const exe = join(dir, 'zonos3-server.exe'); writeFileSync(exe, '');
    const model = join(dir, 'model'); mkdirSync(join(model, 'voices'), { recursive: true }); writeFileSync(join(model, 'backbone-ptq.gguf'), '');
    let spawned: string[] = [];
    let body: Record<string, unknown> = {};
    const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3]);
    const fetchFn = async (url: string, init?: RequestInit) => {
      if (url.endsWith('/v2/health')) return new Response('{}', { status: 200 });
      if (url.endsWith('/v2/speakers')) return Response.json({ speakers: [{ id: 'default_abc', original_name: 'Thiago_pt_M_1.wav' }] });
      if (url.endsWith('/v2/generate')) { body = JSON.parse(String(init?.body)); return new Response(wav, { status: 200 }); }
      return new Response('', { status: 404 });
    };
    const spawn = ((args: string[]) => { spawned = args; return { exited: new Promise(() => undefined), stdout: null, stderr: null, kill() { /* */ } }; }) as unknown as typeof Bun.spawn;
    const z = new Zonos({ logDir: join(dir, 'logs'), fetch: fetchFn, spawn, idleMs: 50 });
    const out = await z.speak({ exe, modelDir: model, gpu: true }, { text: 'Olá a todos', speaker: 10 });
    expect([...out]).toEqual([...wav]);
    expect(spawned).toContain('--gpu');
    expect(spawned).toContain('--tts-default-voices-dir');
    expect(spawned[1]).toBe(join(model, 'backbone-ptq.gguf'));
    expect(body.speaker_embedding_id).toBe('default_abc'); // speaker 10 = Thiago, matched by file name
    expect(body.language).toBe('pt_br'); // his own language when none is given
    z.stop();
  });
  test('a JSON error from the server becomes a plain message', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'zonos-'));
    const exe = join(dir, 'zonos3-server.exe'); writeFileSync(exe, '');
    const model = join(dir, 'model'); mkdirSync(model, { recursive: true }); writeFileSync(join(model, 'backbone-ptq.gguf'), '');
    const fetchFn = async (url: string) => url.endsWith('/v2/generate') ? Response.json({ detail: 'TTS input len 40000 exceeds 32768' }, { status: 400 }) : url.endsWith('/v2/speakers') ? Response.json({ speakers: [] }) : new Response('{}');
    const spawn = (() => ({ exited: new Promise(() => undefined), stdout: null, stderr: null, kill() { /* */ } })) as unknown as typeof Bun.spawn;
    const z = new Zonos({ logDir: join(dir, 'logs'), fetch: fetchFn, spawn, idleMs: 50 });
    await expect(z.speak({ exe, modelDir: model, gpu: false }, { text: 'x', speaker: 0 })).rejects.toThrow(/exceeds 32768/);
    // Copying a recording needs FFmpeg (the server decodes every recording with it).
    const ref = join(dir, 'me.wav'); writeFileSync(ref, 'RIFF');
    await expect(z.speak({ exe, modelDir: model, gpu: false, ffmpeg: null }, { text: 'x', reference: ref })).rejects.toThrow(/FFmpeg/);
    z.stop();
  });
});
