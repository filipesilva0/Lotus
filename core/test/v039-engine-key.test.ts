import { describe, expect, test } from 'bun:test';
import { ENGINE_KEY, engineKeyFor, guardEngine, releaseEngine, withEngineKey } from '../src/engines/engineKey';
import { modelForJob } from '../../src/agents/jobModel';

describe('0.39: the built-in chat engine wants a key', () => {
  test('a long random key, only for engines Lotus started', () => {
    expect(ENGINE_KEY).toMatch(/^[0-9a-f]{48}$/);
    guardEngine('http://127.0.0.1:41001');
    expect(engineKeyFor('http://127.0.0.1:41001/v1/chat/completions')).toBe(ENGINE_KEY);
    expect(engineKeyFor('http://127.0.0.1:41002/v1/chat/completions')).toBeNull();
    expect(engineKeyFor('https://example.com/v1/chat')).toBeNull();
    releaseEngine('http://127.0.0.1:41001');
    expect(engineKeyFor('http://127.0.0.1:41001/health')).toBeNull();
  });
  test('requests to it carry the key; others are left alone; a key of its own wins', async () => {
    const seen: (string | null)[] = [];
    const f = withEngineKey((async (_u: any, init?: any) => { seen.push(new Headers(init?.headers).get('authorization')); return new Response('ok'); }) as any);
    guardEngine('http://127.0.0.1:41003');
    await f('http://127.0.0.1:41003/props');
    await f('http://127.0.0.1:9999/props');
    await f(new URL('http://127.0.0.1:41003/v1/models'), { headers: { Authorization: 'Bearer mine' } });
    expect(seen).toEqual([`Bearer ${ENGINE_KEY}`, null, 'Bearer mine']);
  });
  test('every llama-server start passes --api-key', async () => {
    const src = await Bun.file(new URL('../src/engines/manager.ts', import.meta.url)).text();
    expect(src.match(/'--jinja', '--api-key', ENGINE_KEY\]/g)?.length).toBe(2);
    const rpc = await Bun.file(new URL('../src/engines/rpc.ts', import.meta.url)).text();
    expect(rpc).toContain("key: ENGINE_KEY } };");
  });
  test('the app sends the key it was given', async () => {
    const WIN = { k: '../../src/services/engineKeys' };
    const m = await import(WIN.k) as any;
    m.rememberEngineKey('http://127.0.0.1:41005', 'abc');
    expect(m.builtinKeyFor('http://127.0.0.1:41005/v1/chat/completions')).toBe('abc');
    expect(m.builtinKeyFor('http://127.0.0.1:41006/')).toBeNull();
  });
});

describe('0.39: a missing background model is skipped', () => {
  const s = { backgroundModel: 'nemotron-3-nano-4b', selectedModel: 'gemma' };
  test('installed: used; missing: the chat model; unknown list: as before', () => {
    expect(modelForJob('memory', s, '', null, (id) => id === 'nemotron-3-nano-4b')).toBe('nemotron-3-nano-4b');
    expect(modelForJob('memory', s, '', null, () => false)).toBe('gemma');
    expect(modelForJob('memory', s, '')).toBe('nemotron-3-nano-4b');
  });
});
