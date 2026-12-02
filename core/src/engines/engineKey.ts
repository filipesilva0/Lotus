// 0.39 (critique #12): the built-in llama-server listened on 127.0.0.1 without a key, and it answers any
// web page's request (it allows every origin). So a site open in the browser could read or use the chat
// model. Now each run of the core makes a random key, every llama-server it starts requires it
// (--api-key), and only Lotus's own requests carry it.

import { randomBytes } from 'node:crypto';

/** This core run's key for its own engines. Never saved; a new one each start. */
export const ENGINE_KEY = randomBytes(24).toString('hex');

const origins = new Set<string>();
const originOf = (url: string) => { try { return new URL(url).origin; } catch { return ''; } };

/** An engine at this address wants the key (called when Lotus starts one). */
export function guardEngine(url: string): void { const o = originOf(url); if (o) origins.add(o); }
/** The engine at this address stopped. */
export function releaseEngine(url: string): void { origins.delete(originOf(url)); }
/** The key for a request to this address, when it goes to one of Lotus's own engines. */
export function engineKeyFor(url: string): string | null { return origins.has(originOf(url)) ? ENGINE_KEY : null; }

/** Adds the key to the request when it goes to one of Lotus's own engines (and has no key of its own). */
export function withEngineKey(f: typeof fetch): typeof fetch {
  const wrapped = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    if (!engineKeyFor(url)) return f(input as any, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${ENGINE_KEY}`);
    return f(input as any, { ...init, headers });
  };
  return Object.assign(wrapped, f) as typeof fetch;
}

let installed = false;
/** Once, when the core starts: every request the core makes to its own engines carries the key. */
export function installEngineKey(): void {
  if (installed) return;
  installed = true;
  globalThis.fetch = withEngineKey(globalThis.fetch);
}
