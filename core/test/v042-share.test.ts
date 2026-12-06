// 0.42 Share chat with my network: Lotus keeps one llama-server running for another computer on the
// network (a clinic server, say), on a fixed port with a key, started with the core and again when it
// stops on its own. Lotus's own chats use the same server; images on smaller cards pause it only when
// the person agreed. The stand-in llama-server (fake-engines/fake-llama.ts) checks keys like the real one.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Builtins, freePort, portTaken } from '../src/engines/manager';
import { ENGINE_KEY } from '../src/engines/engineKey';
import { isPrivateLan, isTailscale, newShareKey, readShare, SHARE_CTX, SHARE_KEY, SHARE_PAUSE_NEEDED, SHARE_PORT, shareAddresses, shareKeyOk } from '../src/engines/share';
import { FIREWALL_RULE, firewallAllowScript, firewallCheckScript, firewallStatus } from '../src/engines/firewall';
import { builtinRpc } from '../src/engines/rpc';
import type { Machine } from '../src/engines/machine';

const dirs: string[] = [];
const tmp = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-share-${tag}-`)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* still in use on Windows */ } } });

describe('settings and addresses', () => {
  test('defaults: off, port 8081, 32K context, no key', () => {
    expect(readShare(() => null)).toEqual({ enabled: false, model: '', port: SHARE_PORT, key: '', ctx: SHARE_CTX });
    expect(SHARE_PORT).toBe(8081);
    expect(SHARE_CTX).toBe(32768);
    expect(readShare(() => JSON.stringify({ enabled: true, port: 80, ctx: 99, key: 7 }))).toMatchObject({ enabled: true, port: 8081, ctx: 32768, key: '' });
    expect(readShare(() => '{broken')).toMatchObject({ enabled: false });
  });
  test('a key is 32 random bytes, and a short or odd one is refused', () => {
    const k = newShareKey();
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(newShareKey()).not.toBe(k);
    expect(shareKeyOk(k)).toBe(true);
    expect(shareKeyOk('short')).toBe(false);
    expect(shareKeyOk(`${k},other`)).toBe(false);
  });
  test('the addresses to type in: the home network first, then Tailscale; no virtual adapters, loopback or IPv6', () => {
    const v4 = (address: string, internal = false) => ({ address, family: 'IPv4', internal, netmask: '', mac: '', cidr: null });
    const ifaces = {
      'Wi-Fi': [v4('192.168.1.42'), { address: 'fe80::1', family: 'IPv6', internal: false, netmask: '', mac: '', cidr: null, scopeid: 0 }],
      Tailscale: [v4('100.101.102.103')],
      'vEthernet (WSL)': [v4('172.20.16.1')],
      'Loopback Pseudo-Interface 1': [v4('127.0.0.1', true)],
      Ethernet: [v4('169.254.10.10')],
    } as never;
    expect(shareAddresses(8081, ifaces)).toEqual([
      { kind: 'lan', name: 'Wi-Fi', ip: '192.168.1.42', url: 'http://192.168.1.42:8081' },
      { kind: 'tailscale', name: 'Tailscale', ip: '100.101.102.103', url: 'http://100.101.102.103:8081' },
    ]);
    expect(isTailscale('100.64.0.1') && isTailscale('100.127.255.1') && !isTailscale('100.128.0.1') && !isTailscale('100.63.0.1')).toBe(true);
    expect(isPrivateLan('10.0.0.5') && isPrivateLan('172.16.0.1') && !isPrivateLan('172.32.0.1') && !isPrivateLan('8.8.8.8')).toBe(true);
  });
});

describe('Windows Firewall', () => {
  test('the check and the rule name the port; the rule is for private networks only and goes through Windows\'s own prompt', () => {
    expect(firewallCheckScript(8081)).toContain("$port = '8081'");
    expect(firewallCheckScript(8081)).toContain(FIREWALL_RULE);
    const allow = firewallAllowScript(8081);
    expect(allow).toContain('-Verb RunAs');
    const inner = Buffer.from(/-EncodedCommand (\S+)'/.exec(allow)![1], 'base64').toString('utf16le');
    expect(inner).toContain(`New-NetFirewallRule -DisplayName '${FIREWALL_RULE}'`);
    expect(inner).toContain('-LocalPort 8081 -Profile Private');
    // Nothing but a number gets into the command.
    expect(firewallCheckScript(NaN as unknown as number)).toContain("$port = '0'");
  });
  test.skipIf(process.platform === 'win32')('other systems have nothing to open', async () => {
    expect(await firewallStatus(8081)).toEqual({ windows: false, allowed: true, blocked: false });
  });
});

// ── The engine manager with a stand-in llama-server ─────────────────────────────────────────────────

const FAKES = resolve(import.meta.dir, 'fake-engines');
let fakeExe = '';
beforeAll(async () => {
  // Windows can't run a shell script as llama-server, so the stand-in is compiled once into an .exe.
  if (process.platform !== 'win32') return;
  const out = join(tmp('exe'), 'llama-server.exe');
  const p = Bun.spawn([process.execPath, 'build', '--compile', join(FAKES, 'fake-llama.ts'), '--outfile', out], { stdout: 'ignore', stderr: 'pipe' });
  if ((await p.exited) !== 0) throw new Error(await new Response(p.stderr).text());
  fakeExe = out;
}, 120_000);

const machine = (vramGb: number): Machine => ({ os: 'windows', arch: 'x64', gpu: 'nvidia', gpuName: 'RTX 3060', vramGb, unified: false, ramGb: 32 });

function setup(o: { share?: Record<string, unknown>; vramGb?: number } = {}) {
  const studio = tmp('studio');
  const argsLog = join(studio, 'args.log');
  const bin = join(studio, 'Engines', 'llama.cpp', 'b200');
  mkdirSync(bin, { recursive: true });
  let exe: string;
  if (process.platform === 'win32') {
    exe = join(bin, 'llama-server.exe');
    writeFileSync(exe, readFileSync(fakeExe));
  } else {
    exe = join(bin, 'llama-server');
    writeFileSync(exe, `#!/bin/sh\nFAKE_CFG="${join(bin, 'fake.json')}" exec "${process.execPath}" "${join(FAKES, 'fake-llama.ts')}" "$@"\n`);
    chmodSync(exe, 0o755);
  }
  // The stand-in writes its arguments to args.log and checks keys like llama-server.
  writeFileSync(join(bin, 'fake.json'), JSON.stringify({ args: argsLog, auth: true }));
  writeFileSync(join(studio, 'Engines', 'builtin.json'), JSON.stringify({ llama: { tag: 'b200', flavour: 'cpu', dir: bin, exes: { 'llama-server': exe }, installedAt: 1 } }));
  for (const d of ['gemma', 'qwen']) mkdirSync(join(studio, 'Models', 'chat', d), { recursive: true });
  writeFileSync(join(studio, 'Models', 'chat', 'gemma', 'gemma.gguf'), 'GGUF');
  writeFileSync(join(studio, 'Models', 'chat', 'gemma', 'mmproj.gguf'), 'GGUF');
  writeFileSync(join(studio, 'Models', 'chat', 'qwen', 'qwen.gguf'), 'GGUF');
  writeFileSync(join(studio, 'Models', 'models.json'), JSON.stringify({ version: 1, installed: {
    'gemma-4-12b': { id: 'gemma-4-12b', kind: 'chat', title: 'Gemma 4 12B', files: ['chat/gemma/gemma.gguf', 'chat/gemma/mmproj.gguf'], gguf: 'chat/gemma/gemma.gguf', mmproj: 'chat/gemma/mmproj.gguf', bytes: 1, at: 1 },
    'qwen3-8b': { id: 'qwen3-8b', kind: 'chat', title: 'Qwen 3 8B', files: ['chat/qwen/qwen.gguf'], gguf: 'chat/qwen/qwen.gguf', bytes: 1, at: 1 },
  } }));
  const kv: Record<string, string> = { 'lotus.settings.v1': JSON.stringify({ selectedModel: 'gemma-4-12b' }) };
  if (o.share) kv[SHARE_KEY] = JSON.stringify(o.share);
  const events: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const b = new Builtins({ studio, broadcast: (e) => events.push(e), kvGet: (k) => kv[k] ?? null, kvSet: (k, v) => { kv[k] = v; }, log: (m) => logs.push(m),
    machine: async () => machine(o.vramGb ?? 12), gpuMemory: async () => ({ usedMb: 1000, totalMb: (o.vramGb ?? 12) * 1024 }) });
  const starts = () => (existsSync(argsLog) ? readFileSync(argsLog, 'utf8').split('\n').filter((l) => l.includes('--port')) : []);
  const share = () => readShare((k) => kv[k] ?? null);
  const setShare = (p: Record<string, unknown>) => { kv[SHARE_KEY] = JSON.stringify({ ...JSON.parse(kv[SHARE_KEY] || '{}'), ...p }); };
  return { b, kv, events, logs, starts, share, setShare, studio };
}

const auth = (key?: string): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {});
const waitFor = async (ok: () => boolean, ms = 15_000) => { const t0 = Date.now(); while (!ok()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await Bun.sleep(100); } };

describe('sharing the chat engine', () => {
  test('turned on: one llama-server on every address, the fixed port, the key, 32K context, one slot, and the usual switches', async () => {
    const port = await freePort();
    const t = setup({ share: { enabled: true, port } });
    const st = await t.b.applyShare();
    expect(st).toMatchObject({ enabled: true, state: 'ready', model: 'gemma-4-12b', port, ctx: 32768, restarts: 0 });
    // A key was made once (32 random bytes) and the shared model written down.
    const saved = t.share();
    expect(saved.key).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.model).toBe('gemma-4-12b');
    const [line] = t.starts();
    expect(line).toContain('--host 0.0.0.0');
    expect(line).toContain(`--port ${port}`);
    expect(line).toContain('-c 32768');
    expect(line).toContain('-np 1');
    expect(line).toContain('--jinja');
    expect(line).toContain('--alias gemma-4-12b');
    expect(line).toContain('--mmproj');
    expect(line).toContain('--reasoning-format deepseek');
    expect(line).toContain('--no-webui');
    expect(line).not.toContain('--verbose');
    expect(line).toContain(`--api-key ${saved.key},${ENGINE_KEY}`);
    expect(t.b.chatStatus()).toMatchObject({ state: 'ready', shared: true, model: 'gemma-4-12b' });
    // The key is never in a log line or an event.
    expect(t.logs.join('\n')).not.toContain(saved.key);
    expect(JSON.stringify(t.events)).not.toContain(saved.key);
    expect(JSON.stringify(st)).not.toContain(saved.key);

    // The other computer: nothing without the key but /health; with it, the model list and chat. Lotus's own key works too.
    const base = `http://127.0.0.1:${port}`;
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/v1/models`)).status).toBe(401);
    expect((await fetch(`${base}/v1/models`, { headers: auth(saved.key) })).status).toBe(200);
    const chat = (key?: string) => fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(key) }, body: JSON.stringify({ model: 'gemma-4-12b', messages: [{ role: 'user', content: 'hi' }] }) });
    expect((await chat()).status).toBe(401);
    expect((await chat('wrong')).status).toBe(401);
    expect((await chat(saved.key)).status).toBe(200);
    expect((await chat(ENGINE_KEY)).status).toBe(200);
    t.b.shutdown();
  }, 60_000);

  test('Lotus\'s own chats use the shared server: another model, Auto or a bigger context get the same server, unchanged', async () => {
    const port = await freePort();
    const t = setup({ share: { enabled: true, port, ctx: 16384 } });
    await t.b.applyShare();
    const url = `http://127.0.0.1:${port}`;
    expect(await t.b.ensureChat('qwen3-8b', { auto: true })).toBe(url);
    expect(await t.b.ensureChat('gemma-4-12b', { ctx: 65536, grow: true })).toBe(url);
    expect(t.b.chatModelFor('qwen3-8b')).toBe('gemma-4-12b');
    expect(t.starts().length).toBe(1);
    expect(t.b.chatStatus().ctx).toBe(16384);
    // Compare can't load a second model next to it.
    expect((await t.b.pairFit('gemma-4-12b', 'qwen3-8b', 8192)).reason).toBe('shared');
    t.b.shutdown();
  }, 60_000);

  test('nothing stops it silently: Unload is refused, the shared model and llama.cpp can\'t be removed', async () => {
    const port = await freePort();
    const t = setup({ share: { enabled: true, port } });
    await t.b.applyShare();
    const rpc = (method: string, a: Record<string, unknown> = {}) => builtinRpc(t.b, null as never, t.studio, method, a, () => undefined);
    expect((await rpc('chat_stop')).value).toBe(false);
    expect(t.b.chatStatus().state).toBe('ready');
    expect(() => t.b.removeModel('gemma-4-12b')).toThrow(/shared with your network/);
    expect(() => t.b.removeEngine('llama')).toThrow(/Turn sharing off/);
    expect(t.b.removeModel('qwen3-8b')).toBe(true);
    const st = (await rpc('share_status')).value as { state: string; addresses: unknown[] };
    expect(st.state).toBe('ready');
    expect(Array.isArray(st.addresses)).toBe(true);
    t.b.shutdown();
  }, 60_000);

  test('when it stops on its own it is started again', async () => {
    const port = await freePort();
    const t = setup({ share: { enabled: true, port } });
    await t.b.applyShare();
    const proc = (t.b as unknown as { chatProc: { kill: () => void } }).chatProc;
    proc.kill();
    await waitFor(() => t.starts().length >= 2 && t.b.chatStatus().state === 'ready');
    expect((await t.b.shareStatus())).toMatchObject({ state: 'ready', restarts: 1 });
    expect(t.logs.some((l) => /stopped on its own/.test(l))).toBe(true);
    const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(t.share().key) }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) });
    expect(r.status).toBe(200);
    t.b.shutdown();
  }, 60_000);

  test('turned off: the shared server stops and chat goes back to a private one on this computer', async () => {
    const port = await freePort();
    const t = setup({ share: { enabled: true, port } });
    await t.b.applyShare();
    t.setShare({ enabled: false });
    expect(await t.b.applyShare()).toMatchObject({ enabled: false, state: 'off' });
    expect(t.b.chatStatus().state).toBe('stopped');
    await Bun.sleep(300);
    const url = await t.b.ensureChat('qwen3-8b', { ctx: 8192 });
    expect(url).not.toBe(`http://127.0.0.1:${port}`);
    const last = t.starts().pop()!;
    expect(last).toContain('--host 127.0.0.1');
    expect(last).toContain('--alias qwen3-8b');
    expect(last).not.toContain(t.share().key);
    expect(t.b.chatStatus().shared).toBeUndefined();
    t.b.shutdown();
  }, 60_000);

  test('a port another program uses: a plain error, and it keeps trying', async () => {
    const busy = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('not llama-server', { status: 404 }) });
    const t = setup({ share: { enabled: true, port: busy.port } });
    const st = await t.b.applyShare();
    expect(st.state).toBe('error');
    expect(st.error).toContain(`Port ${busy.port} is already used by another program`);
    busy.stop(true);
    t.b.shutdown();
  }, 30_000);

  test('images on a smaller card: refused unless the person agreed; agreed, the server stops for them and comes back', async () => {
    const port = await freePort();
    const t = setup({ share: { enabled: true, port }, vramGb: 12 });
    await t.b.applyShare();
    expect((await t.b.shareStatus()).pausesImages).toBe(true);
    const inner = t.b as unknown as { pauseShare: (agreed: boolean, what: 'images') => Promise<boolean>; resumeShare: () => void };
    await expect(inner.pauseShare(false, 'images')).rejects.toThrow(SHARE_PAUSE_NEEDED);
    expect(t.b.chatStatus().state).toBe('ready');

    await inner.pauseShare(true, 'images');
    expect(t.b.chatStatus().state).toBe('stopped');
    expect((await t.b.shareStatus()).state).toBe('paused');
    // A chat during the pictures waits for the shared server instead of starting another.
    let got = '';
    const waiting = t.b.ensureChat('gemma-4-12b', { auto: true }).then((u) => { got = u; });
    await Bun.sleep(400);
    expect(got).toBe('');
    inner.resumeShare();
    await waiting;
    expect(got).toBe(`http://127.0.0.1:${port}`);
    // Started again on the same port (Windows may hold the port a moment, so it can take another try).
    expect(t.starts().length).toBeGreaterThanOrEqual(2);
    expect(t.starts().pop()).toContain(`--host 0.0.0.0 --port ${port}`);
    expect((await t.b.shareStatus()).state).toBe('ready');
    expect(t.logs.some((l) => /paused while images are made/.test(l))).toBe(true);
    t.b.shutdown();
  }, 60_000);

  test('the messages llama-server and Bun print for a taken port are recognised', () => {
    expect(portTaken("couldn't bind HTTP server socket, hostname: 0.0.0.0, port: 8081")).toBe(true);
    expect(portTaken('error: Failed to start server. Is port 8081 in use?')).toBe(true);
    expect(portTaken('main: server is listening on http://0.0.0.0:8081')).toBe(false);
  });

  test('a 16 GB card makes images next to it, without asking', async () => {
    const t = setup({ share: { enabled: true, port: await freePort() }, vramGb: 16 });
    expect((await t.b.shareStatus()).pausesImages).toBe(false);
    await t.b.checkImagesMayRun(false);
    t.b.shutdown();
  });

  test('an image without the yes is refused before anything is saved', async () => {
    const t = setup({ share: { enabled: true, port: await freePort() }, vramGb: 12 });
    const profile = { id: 'p', name: 'SDXL', family: 'sdxl', files: { model: 'x.safetensors' } };
    await expect(builtinRpc(t.b, null as never, t.studio, 'image_builtin', { profile, prompt: 'an apple' }, () => undefined)).rejects.toThrow(SHARE_PAUSE_NEEDED);
    expect(existsSync(join(t.studio, 'Images'))).toBe(false);
    await t.b.checkImagesMayRun(true);
    t.setShare({ enabled: false });
    await t.b.checkImagesMayRun(false);
    t.b.shutdown();
  });

  test('generateImage and the image RPC pass the person\'s answer on; the image tool and video never stop it', async () => {
    const src = await Bun.file(new URL('../src/engines/manager.ts', import.meta.url)).text();
    expect(src).toContain("paused = await this.pauseShare(o.pauseShare === true, 'images')");
    expect(src).toContain('finally { this.imageBusy = false; if (paused) this.resumeShare(); }');
    expect(src).toContain('making video on this graphics card would stop the shared AI');
    const rpc = await Bun.file(new URL('../src/engines/rpc.ts', import.meta.url)).text();
    expect(rpc).toContain('pauseShare: a.pauseShare === true');
    const tool = await Bun.file(new URL('../src/tools/image.ts', import.meta.url)).text();
    expect(tool).not.toContain('pauseShare');
  });
});
