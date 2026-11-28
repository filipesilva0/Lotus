// 0.28.0 Model control centre: sizes on Hugging Face, the size picker's labels, browse filters,
// context window warnings, presets, cloud services and the Ollama-style local API.

import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entryById, entryMatches, hfRepoOf, listQuants, parseCustomSource, quantNeedGb, quantOf, quantQuality, sizeFit, suggestQuant, LIBRARY } from '../../src/models/library';
import { contextVerdict, contextWords, nearestStop, CONTEXT_STOPS } from '../../src/models/contextFit';
import { applyPreset, cleanPresets, leavesPc, presetFromCurrent, presetStillOn, presetWhere } from '../../src/chat/presets';
import { Builtins } from '../src/engines/manager';
import { openDb } from '../src/db';
import { kvApply } from '../src/kv';
import { LocalApi, ollamaModel, sseToNdjson, toOpenAiMessages } from '../src/localApi';

const GB = 1024 ** 3;

describe('reading Hugging Face names and links', () => {
  test('every way people name a model', () => {
    expect(hfRepoOf('unsloth/Qwen3-14B-GGUF')).toEqual({ repo: 'unsloth/Qwen3-14B-GGUF' });
    expect(hfRepoOf('unsloth/Qwen3-14B-GGUF:q5_k_m')).toEqual({ repo: 'unsloth/Qwen3-14B-GGUF', quant: 'Q5_K_M' });
    expect(hfRepoOf('hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M')).toEqual({ repo: 'bartowski/Llama-3.2-3B-Instruct-GGUF', quant: 'Q4_K_M' });
    expect(hfRepoOf('https://huggingface.co/unsloth/Qwen3-14B-GGUF')).toEqual({ repo: 'unsloth/Qwen3-14B-GGUF' });
    expect(hfRepoOf('https://huggingface.co/unsloth/Qwen3-14B-GGUF/tree/main')).toEqual({ repo: 'unsloth/Qwen3-14B-GGUF' });
    expect(hfRepoOf('https://huggingface.co/unsloth/Qwen3-14B-GGUF?library=llama.cpp')).toEqual({ repo: 'unsloth/Qwen3-14B-GGUF' });
    expect(hfRepoOf('https://huggingface.co/unsloth/Qwen3-14B-GGUF/blob/main/Qwen3-14B-Q6_K.gguf')).toEqual({ repo: 'unsloth/Qwen3-14B-GGUF', quant: 'Q6_K', file: 'Qwen3-14B-Q6_K.gguf' });
    expect(hfRepoOf('https://example.com/a/b')).toBeNull();
    expect(hfRepoOf('just-words')).toBeNull();
    expect(hfRepoOf('https://huggingface.co/datasets/x/y')).toBeNull();
  });
  test('model pages and hf.co names install as a GGUF repo; file links stay one file', () => {
    expect(parseCustomSource('https://huggingface.co/unsloth/Qwen3-14B-GGUF/tree/main')).toEqual({ type: 'hf-gguf', repo: 'unsloth/Qwen3-14B-GGUF', quant: 'Q4_K_M' });
    expect(parseCustomSource('hf.co/unsloth/Qwen3-14B-GGUF:Q8_0')).toEqual({ type: 'hf-gguf', repo: 'unsloth/Qwen3-14B-GGUF', quant: 'Q8_0' });
    expect(parseCustomSource('owner/model:Q5_K_M')).toEqual({ type: 'hf-gguf', repo: 'owner/model', quant: 'Q5_K_M' });
    expect(parseCustomSource('https://huggingface.co/a/b/blob/main/x-Q4_K_M.gguf')).toMatchObject({ type: 'file', fileName: 'x-Q4_K_M.gguf', url: 'https://huggingface.co/a/b/resolve/main/x-Q4_K_M.gguf' });
    expect(parseCustomSource('https://civitai.example/model.safetensors')).toMatchObject({ type: 'file' });
  });
  test('size tags in file names', () => {
    expect(quantOf('Qwen3-14B-Q4_K_M.gguf')).toBe('Q4_K_M');
    expect(quantOf('Qwen3-14B-UD-IQ2_XXS.gguf')).toBe('IQ2_XXS');
    expect(quantOf('Q8_0/Qwen3-235B-Q8_0-00001-of-00006.gguf')).toBe('Q8_0');
    expect(quantOf('BF16/model-00002-of-00003.gguf')).toBe('BF16');
    expect(quantOf('model.f16.gguf')).toBe('F16');
    expect(quantOf('README.md')).toBeUndefined();
  });
});

const REPO_FILES = [
  { path: 'README.md', size: 1000 },
  { path: 'm-Q2_K.gguf', size: 3 * GB },
  { path: 'm-Q4_K_M.gguf', size: 5 * GB },
  { path: 'm-Q8_0.gguf', size: 9 * GB },
  { path: 'BF16/m-BF16-00001-of-00002.gguf', size: 8 * GB },
  { path: 'BF16/m-BF16-00002-of-00002.gguf', size: 8 * GB },
  { path: 'mmproj-F16.gguf', size: 0.5 * GB },
  { path: 'mmproj-BF16.gguf', size: 0.5 * GB },
  { path: 'mtp-m-Q4_K_M.gguf', size: 0.3 * GB },
];

describe('the sizes of one model', () => {
  test('one row per size, parts added up, smallest first, vision file apart', () => {
    const { quants, mmprojBytes } = listQuants(REPO_FILES);
    expect(quants.map((q) => q.quant)).toEqual(['Q2_K', 'Q4_K_M', 'Q8_0', 'BF16']);
    expect(quants.find((q) => q.quant === 'BF16')).toEqual({ quant: 'BF16', bytes: 16 * GB, parts: 2 });
    expect(mmprojBytes).toBe(0.5 * GB);
  });
  test('plain quality words', () => {
    expect(quantQuality('Q4_K_M').label).toContain('Good');
    expect(quantQuality('Q8_0').label).toBe('Almost the original');
    expect(quantQuality('BF16').label).toBe('Original quality');
    expect(quantQuality('IQ2_XXS').rank).toBeLessThan(quantQuality('Q3_K_M').rank);
  });
  test('memory needed is the file plus room for an 8K chat', () => {
    const need = quantNeedGb(5 * GB);
    expect(need).toBeGreaterThan(5.4);
    expect(need).toBeLessThan(7);
  });
  test('Fits well, Will be slow, Won’t fit, for every kind of PC', () => {
    const card8 = { gpu: 'nvidia', vramGb: 8, unified: false, ramGb: 32 };
    const card24 = { gpu: 'nvidia', vramGb: 24, unified: false, ramGb: 64 };
    const noGpu = { gpu: 'none', vramGb: 0, unified: false, ramGb: 16 };
    expect(sizeFit(6, card8)).toBe('good');
    expect(sizeFit(9.5, card8)).toBe('slow');
    expect(sizeFit(20, card8)).toBe('no');
    expect(sizeFit(20, card24)).toBe('good');
    expect(sizeFit(1.5, noGpu)).toBe('good');
    expect(sizeFit(6, noGpu)).toBe('slow');
    expect(sizeFit(12, noGpu)).toBe('no');
    expect(sizeFit(6, null)).toBeNull();
  });
  test('the suggested size scales with the PC', () => {
    const { quants, mmprojBytes } = listQuants(REPO_FILES);
    expect(suggestQuant(quants, mmprojBytes, { gpu: 'nvidia', vramGb: 8, unified: false, ramGb: 32 })).toBe('Q4_K_M');
    expect(suggestQuant(quants, mmprojBytes, { gpu: 'nvidia', vramGb: 24, unified: false, ramGb: 64 })).toBe('Q8_0');
    expect(suggestQuant(quants, mmprojBytes, { gpu: 'nvidia', vramGb: 4, unified: false, ramGb: 16 })).toBe('Q2_K');
    expect(suggestQuant(quants, mmprojBytes, { gpu: 'none', vramGb: 0, unified: false, ramGb: 16 })).toBe('Q4_K_M');
    expect(suggestQuant([], 0, null)).toBeUndefined();
  });
});

describe('browse filters', () => {
  test('read from the catalog', () => {
    const chat = LIBRARY.filter((e) => e.kind === 'chat');
    expect(chat.filter((e) => entryMatches(e, 'vision')).length).toBeGreaterThan(3);
    expect(chat.filter((e) => entryMatches(e, 'tools')).length).toBeGreaterThan(1);
    expect(chat.filter((e) => entryMatches(e, 'code')).length).toBeGreaterThan(0);
    expect(entryMatches(entryById('phi-4-mini')!, 'vision')).toBe(false);
    expect(entryMatches(entryById('qwen3-8b')!, 'tools')).toBe(true);
  });
});

describe('context window control', () => {
  const fit = { fits: true, budgetMb: 7000, baseMb: 5000, kvPerToken: 64 * 1024, measured: true };
  test('stops and words', () => {
    expect(nearestStop(4096)).toBe(4096);
    expect(nearestStop(10000)).toBe(8192);
    expect(nearestStop(999999)).toBe(CONTEXT_STOPS[CONTEXT_STOPS.length - 1]);
    expect(contextWords(16384)).toBe('16K tokens, about 12,000 words');
  });
  test('a plain warning when it won’t fit', () => {
    expect(contextVerdict(fit, 8192).level).toBe('ok');
    expect(contextVerdict(fit, 24576).level).toBe('tight');
    const no = contextVerdict(fit, 65536);
    expect(no.level).toBe('no');
    expect(no.text).toContain('Won’t fit');
    expect(no.text).toContain('processor');
    expect(contextVerdict({ ...fit, measured: false, budgetMb: null }, 8192).level).toBe('unknown');
    expect(contextVerdict(null, 8192).level).toBe('unknown');
  });
});

describe('presets', () => {
  const now = { selectedModel: 'qwen3-8b', llmBackend: 'builtin' as const, llamacppUrl: '', temperature: 0.3, autoScale: false, contextWindow: 16384 };
  test('saved from what is chosen, and applied back', () => {
    const p = presetFromCurrent('p1', '  Fast coder  ', now, { thinkLevel: 'low', personalityId: 'pirate' });
    expect(p).toMatchObject({ id: 'p1', name: 'Fast coder', model: 'qwen3-8b', backend: 'builtin', context: 16384, thinkLevel: 'low', personalityId: 'pirate' });
    expect(p.url).toBeUndefined();
    const a = applyPreset(p);
    expect(a.settings).toMatchObject({ selectedModel: 'qwen3-8b', llmBackend: 'builtin', temperature: 0.3, autoScale: false, contextWindow: 16384, activePresetId: 'p1' });
    expect(a.session).toEqual({ thinkLevel: 'low', thinking: true, personalityId: 'pirate' });
    expect(applyPreset({ ...p, context: 'auto', personalityId: '' }).settings.autoScale).toBe(true);
    expect(applyPreset({ ...p, temperature: 9 }).settings.temperature).toBe(2);
  });
  test('cloud presets remember their service, and say where they run', () => {
    const cloud = presetFromCurrent('p2', 'Careful writer', { ...now, llmBackend: 'llamacpp', llamacppUrl: 'https://api.openai.com', selectedModel: 'gpt-5-mini', autoScale: true }, { thinkLevel: 'high' });
    expect(cloud.url).toBe('https://api.openai.com');
    expect(cloud.context).toBe('auto');
    expect(applyPreset(cloud).settings.llamacppUrl).toBe('https://api.openai.com');
    expect(presetWhere(cloud, () => 'OpenAI')).toBe('Cloud: OpenAI');
    expect(presetWhere({ backend: 'builtin' })).toBe('On this PC');
    expect(presetWhere({ backend: 'llamacpp', url: 'http://127.0.0.1:8080' })).toBe('On this PC (your server)');
  });
  test('a preset is no longer on once the model is changed by hand', () => {
    const p = presetFromCurrent('p1', 'x', now, { thinkLevel: 'off' });
    expect(presetStillOn(p, now)).toBe(true);
    expect(presetStillOn(p, { ...now, selectedModel: 'other' })).toBe(false);
    expect(presetStillOn(undefined, now)).toBe(false);
  });
  test('knows when messages leave the PC', () => {
    expect(leavesPc({ llmBackend: 'builtin', llamacppUrl: 'https://api.openai.com' })).toBe(false);
    expect(leavesPc({ llmBackend: 'llamacpp', llamacppUrl: 'https://api.openai.com' })).toBe(true);
    expect(leavesPc({ llmBackend: 'llamacpp', llamacppUrl: 'http://192.168.1.20:8080' })).toBe(false);
    expect(leavesPc({ llmBackend: 'ollama', llamacppUrl: '' }, 'http://127.0.0.1:11434')).toBe(false);
    expect(leavesPc({ llmBackend: 'ollama', llamacppUrl: '' }, 'https://ollama.example.com')).toBe(true);
  });
  test('bad saved presets are dropped', () => {
    expect(cleanPresets([{ id: 'a', name: 'A', model: 'm', backend: 'builtin' }, { id: 'b' }, null, 'x', { id: 'c', name: 'C', model: 'm', backend: 'nope' }]).map((p) => p.id)).toEqual(['a']);
    expect(cleanPresets(undefined)).toEqual([]);
  });
});

describe('Hugging Face lookups in the core', () => {
  const seen: string[] = [];
  const fetch = (async (url: string) => {
    seen.push(url);
    if (url.includes('/api/models/owner/missing')) return new Response('no', { status: 404 });
    if (url.includes('/tree/main?recursive=true')) return Response.json([...REPO_FILES.map((f) => ({ type: 'file', path: f.path, size: f.size })), { type: 'directory', path: 'BF16' }]);
    if (url.endsWith('/api/models/owner/m-GGUF')) return Response.json({ tags: ['gguf', 'license:apache-2.0'], cardData: { license: 'apache-2.0' } });
    if (url.includes('/api/models/owner/missing')) return new Response('no', { status: 404 });
    if (url.includes('/api/models?search=')) return Response.json([{ id: 'a/Qwen-Coder-GGUF', downloads: 1200, likes: 4, tags: ['gguf'] }, { id: 'b/Gemma-Vision-GGUF', downloads: 50, pipeline_tag: 'image-text-to-text' }]);
    return new Response('?', { status: 500 });
  }) as unknown as typeof globalThis.fetch;
  const b = new Builtins({ studio: mkdtempSync(join(tmpdir(), 'lotus-v028-')), broadcast: () => undefined, kvGet: () => null, kvSet: () => undefined, fetch, hfBase: 'https://hf.test',
    machine: async () => ({ os: 'windows', arch: 'x64', gpu: 'nvidia', gpuName: 'Test 8 GB', vramGb: 8, unified: false, ramGb: 32 }) } as never);
  test('every size of a model, from its page link', async () => {
    const r = await b.inspectHf('https://huggingface.co/owner/m-GGUF/tree/main');
    expect(r.repo).toBe('owner/m-GGUF');
    expect(r.quants.map((q) => q.quant)).toEqual(['Q2_K', 'Q4_K_M', 'Q8_0', 'BF16']);
    expect(r.vision).toBe(true);
    expect(r.licence).toBe('apache-2.0');
    expect(r.suggested).toBe('Q4_K_M');
    expect(r.noGguf).toBe(false);
    expect(seen[0]).toBe('https://hf.test/api/models/owner/m-GGUF/tree/main?recursive=true');
  });
  test('a size named in the link is the one suggested', async () => {
    expect((await b.inspectHf('owner/m-GGUF:Q8_0')).suggested).toBe('Q8_0');
  });
  test('a model that isn’t there says so', async () => {
    await expect(b.inspectHf('owner/missing')).rejects.toThrow('no public model');
    await expect(b.inspectHf('not a model')).rejects.toThrow('Paste a Hugging Face model');
  });
  test('search finds GGUF models and marks code and vision', async () => {
    const hits = await b.searchHf('qwen');
    expect(seen.at(-1)).toContain('search=qwen&filter=gguf&sort=downloads');
    expect(hits).toEqual([
      { repo: 'a/Qwen-Coder-GGUF', downloads: 1200, likes: 4, vision: false, code: true },
      { repo: 'b/Gemma-Vision-GGUF', downloads: 50, likes: 0, vision: true, code: false },
    ]);
    expect(await b.searchHf('  ')).toEqual([]);
  });
});

describe('Ollama-style local API', async () => {
  const db = openDb(mkdtempSync(join(tmpdir(), 'lotus-api28-')));
  const KEY = 'lotus-test-key-0123456789';
  const set = (ollama: boolean) => kvApply(db, { set: { 'lotus.localApi.v1': JSON.stringify({ enabled: true, port: 11998, key: KEY, ollama }) }, remove: [] });
  kvApply(db, { set: {
    'lotus.settings.v1': JSON.stringify({ llmBackend: 'llamacpp', llamacppUrl: 'https://api.example.test', selectedModel: 'gpt-small' }),
    'lotus.engineAuth.v1': JSON.stringify({ llamacpp: 'sk-cloud' }),
  }, remove: [] });
  set(true);
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetch = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ url, body });
    if (url.endsWith('/v1/models')) return Response.json({ data: [{ id: 'gpt-small' }, { id: 'qwen3-8b-q4_k_m' }] });
    if (body.stream) {
      const sse = 'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\ndata: [DONE]\n\n';
      return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
    }
    return Response.json({ choices: [{ message: { content: 'Hello' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 1 } });
  }) as unknown as typeof globalThis.fetch;
  const api = new LocalApi({ db, fetch });
  const req = (path: string, body?: unknown, o: { key?: string; origin?: string } = {}) => new Request(`http://127.0.0.1:11998${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...(o.origin ? { origin: o.origin } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

  test('answers like Ollama without a key when turned on', async () => {
    expect(await (await api.handle(req('/'))).text()).toBe('Ollama is running');
    expect(((await (await api.handle(req('/api/version'))).json()) as { version: string }).version).toMatch(/^\d+\.\d+/);
    const tags = await (await api.handle(req('/api/tags'))).json() as { models: { name: string; details: { quantization_level: string } }[] };
    expect(tags.models.map((m) => m.name)).toEqual(['gpt-small', 'qwen3-8b-q4_k_m']);
    expect(tags.models[1].details.quantization_level).toBe('Q4_K_M');
  });
  test('/api/chat streams one JSON per line', async () => {
    const r = await api.handle(req('/api/chat', { model: 'gpt-small', messages: [{ role: 'user', content: 'hi', images: ['AAAA'] }], options: { temperature: 0.2, num_predict: 50 } }));
    expect(r.headers.get('content-type')).toBe('application/x-ndjson');
    const lines = (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => l.message.content).join('')).toBe('Hello');
    expect(lines.at(-1)).toMatchObject({ done: true, done_reason: 'stop', prompt_eval_count: 5, eval_count: 2 });
    const sent = calls.at(-1)!;
    expect(sent.url).toBe('https://api.example.test/v1/chat/completions');
    expect(sent.body).toMatchObject({ model: 'gpt-small', stream: true, temperature: 0.2, max_tokens: 50 });
    expect((sent.body.messages as { content: unknown[] }[])[0].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } });
  });
  test('/api/generate without streaming, with the chosen model', async () => {
    const j = await (await api.handle(req('/api/generate', { prompt: 'hi', system: 'Be brief', stream: false }))).json();
    expect(j).toMatchObject({ model: 'gpt-small', response: 'Hello', done: true });
    expect((calls.at(-1)!.body.messages as { role: string }[]).map((m) => m.role)).toEqual(['system', 'user']);
    const load = await (await api.handle(req('/api/generate', { model: 'gpt-small' }))).json();
    expect(load).toMatchObject({ done: true, done_reason: 'load' });
  });
  test('/api/show answers', async () => {
    expect((await api.handle(req('/api/show', { model: 'gpt-small' }))).status).toBe(200);
  });
  test('off: Ollama paths need the key, and web pages never get in', async () => {
    set(false);
    expect((await api.handle(req('/api/tags'))).status).toBe(401);
    expect((await api.handle(req('/api/tags', undefined, { key: KEY }))).status).toBe(200);
    set(true);
    expect((await api.handle(req('/api/tags', undefined, { origin: 'https://evil.test' }))).status).toBe(403);
    expect((await api.handle(req('/v1/models'))).status).toBe(401);
  });
  test('the status says where Ollama apps point', () => {
    expect(api.status()).toMatchObject({ ollama: true, ollamaUrl: 'http://127.0.0.1:11998' });
  });
  test('pieces', async () => {
    expect(ollamaModel('qwen3-8b-q4_k_m', 5).details).toMatchObject({ parameter_size: '8B', quantization_level: 'Q4_K_M' });
    expect(toOpenAiMessages([{ role: 'weird', content: 'x' }])).toEqual([{ role: 'user', content: 'x' }]);
    const split = new ReadableStream<Uint8Array>({ start(c) { const e = new TextEncoder(); c.enqueue(e.encode('data: {"choices":[{"delta":{"con')); c.enqueue(e.encode('tent":"A"}}]}\n\n')); c.close(); } });
    const out = await new Response(sseToNdjson(split, 'generate', 'm')).text();
    expect(out.trim().split('\n').map((l) => JSON.parse(l).response)).toEqual(['A', '']);
  });
});
