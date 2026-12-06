// 0.42 "Share chat with my network": other computers on the same network (or on Tailscale) use Lotus's
// chat model, the way they would use any OpenAI-style server (/v1/models, /props, /v1/chat/completions).
// While it is on, Lotus keeps its own llama-server running with one model, listening on every network
// address (--host 0.0.0.0) on a fixed port, and every request needs the key shown in Settings → Models.
// Lotus's own Chat, Work and Tasks use that same server, so the other computer always finds the model
// loaded. Making images on a smaller graphics card pauses it, and only after the person agrees.
//
// Settings live in kv `lotus.share.v1`: { enabled, model, port, key, ctx }. The key is never logged.

import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';

export const SHARE_KEY = 'lotus.share.v1';
export const SHARE_PORT = 8081;
export const SHARE_CTX = 32768;
/** Context sizes offered in Settings. */
export const SHARE_CTX_CHOICES = [8192, 16384, 32768, 65536];

export interface ShareSettings { enabled: boolean; model: string; port: number; key: string; ctx: number }

export type ShareState = 'off' | 'starting' | 'ready' | 'paused' | 'error';
export interface ShareAddress { kind: 'lan' | 'tailscale'; name: string; ip: string; url: string }
export interface ShareStatus {
  enabled: boolean; state: ShareState; model: string; port: number; ctx: number;
  /** What to type into the other computer: this computer's network addresses, with the port. */
  addresses: ShareAddress[];
  error?: string;
  /** Making images on this computer stops the shared engine first (graphics cards under 16 GB). */
  pausesImages: boolean;
  /** Times the engine stopped on its own and was started again since sharing was turned on. */
  restarts: number;
}

/** A new key: 32 random bytes as hex. */
export const newShareKey = () => randomBytes(32).toString('hex');

/** The saved settings, with defaults for anything missing or out of range. */
export function readShare(kvGet: (k: string) => string | null): ShareSettings {
  let s: Partial<ShareSettings> = {};
  try { s = JSON.parse(kvGet(SHARE_KEY) || '{}'); } catch { /* defaults */ }
  const port = typeof s.port === 'number' && s.port >= 1024 && s.port <= 65535 ? Math.round(s.port) : SHARE_PORT;
  const ctx = typeof s.ctx === 'number' && s.ctx >= 4096 && s.ctx <= 131072 ? Math.round(s.ctx) : SHARE_CTX;
  return { enabled: s.enabled === true, model: typeof s.model === 'string' ? s.model : '', port, key: typeof s.key === 'string' ? s.key : '', ctx };
}

/** Long enough to be a real key (newShareKey makes 64 characters). */
export const shareKeyOk = (key: string) => key.length >= 32 && !/[\s,]/.test(key);

/** Tailscale gives each computer an address in 100.64.0.0/10. */
export const isTailscale = (ip: string) => { const [a, b] = ip.split('.').map(Number); return a === 100 && b >= 64 && b <= 127; };
/** Home and office networks: 10.x, 172.16–31.x, 192.168.x. */
export const isPrivateLan = (ip: string) => {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};
/** Adapters that are not a real network: WSL, Hyper-V, Docker, VirtualBox, VMware. */
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|docker|^br-|^veth|^virbr|Loopback/i;

type Ifaces = ReturnType<typeof networkInterfaces>;

/**
 * This computer's addresses another computer can reach it at: its home or office network (LAN) and
 * Tailscale, each with the port. Virtual adapters and IPv6 are left out.
 */
export function shareAddresses(port: number, ifaces: Ifaces = networkInterfaces()): ShareAddress[] {
  const out: ShareAddress[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) {
      if (a.internal || a.family !== 'IPv4') continue;
      const kind = isTailscale(a.address) || /tailscale/i.test(name) ? 'tailscale' : isPrivateLan(a.address) && !VIRTUAL.test(name) ? 'lan' : null;
      if (!kind || out.some((o) => o.ip === a.address)) continue;
      out.push({ kind, name, ip: a.address, url: `http://${a.address}:${port}` });
    }
  }
  return out.sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'lan' ? -1 : 1));
}

/** The message when something would stop the shared engine without asking. */
export const SHARE_PAUSE_NEEDED = 'Lotus is sharing chat with your network, and making this on this graphics card stops the shared AI until it is done. Make it on the Images page, where Lotus asks first, or turn sharing off in Settings → Models.';
