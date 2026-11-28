// 0.28.0: cloud models with your own key, out of Advanced into Settings → Models. Each service keeps its
// own key (so presets can mix OpenAI and Groq), in the same secret store as the engine keys
// (kv lotus.engineAuth.v1, under "cloud:<address>"): it stays on this PC and is left out of backups
// unless you ask for keys. Chat then talks to the chosen service as an OpenAI-style server
// (llmBackend 'llamacpp' with its address), as it did before.

import { kv } from '../lib/store';
import { http, timeoutSignal } from '../lib/http';
import { setLlamacppToken, llamacppToken, authHeaderFromToken } from './engineConfig';

import type { CloudProvider } from '../types/lotus';
export type { CloudProvider };

/** OpenAI-style services. Lotus adds /v1/chat/completions to the address. */
export const CLOUD_PROVIDERS: CloudProvider[] = [
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com', keys: 'https://platform.openai.com/api-keys' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api', keys: 'https://openrouter.ai/keys' },
  { id: 'groq', name: 'Groq', url: 'https://api.groq.com/openai', keys: 'https://console.groq.com/keys' },
  { id: 'mistral', name: 'Mistral', url: 'https://api.mistral.ai', keys: 'https://console.mistral.ai/api-keys' },
];

const AUTH_KEY = 'lotus.engineAuth.v1';
const trim = (u: string) => u.trim().replace(/\/+$/, '').replace(/\/v1$/, '');

/** Every service: the built-in list and the ones you added. */
export function allProviders(custom: CloudProvider[] | undefined): CloudProvider[] {
  return [...CLOUD_PROVIDERS, ...(custom ?? []).filter((c) => c && c.url && c.name).map((c) => ({ ...c, custom: true }))];
}
export const providerFor = (url: string, custom?: CloudProvider[]) => allProviders(custom).find((p) => trim(url) === trim(p.url));

/** A service address people type: https only (keys must never travel in the clear), no /v1 at the end. */
export function cleanServiceUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'https:' && !/^(localhost|127\.|10\.|192\.168\.)/.test(u.hostname)) return null;
  return trim(`${u.origin}${u.pathname}`);
}

const readMap = (): Record<string, string> => { try { return JSON.parse(kv.getItem(AUTH_KEY) || '{}'); } catch { return {}; } };

export function cloudKey(url: string): string {
  const m = readMap();
  return m[`cloud:${trim(url)}`] ?? '';
}
export function setCloudKey(url: string, key: string) {
  const m = readMap();
  const k = `cloud:${trim(url)}`;
  if (key.trim()) m[k] = key.trim(); else delete m[k];
  kv.setItem(AUTH_KEY, JSON.stringify(m));
}
/** Before 0.28 one key was kept for "your server"; it belongs to whichever service chat used then. */
export function migrateCloudKey(currentUrl: string) {
  if (!currentUrl || cloudKey(currentUrl)) return;
  const old = llamacppToken();
  if (old && providerFor(currentUrl)) setCloudKey(currentUrl, old);
}

/** Chat uses this service from now on, with its own key. Returns the settings to save. */
export function serviceSettings(url: string): { llmBackend: 'llamacpp'; llamacppUrl: string } {
  const key = cloudKey(url);
  if (key) setLlamacppToken(key);
  return { llmBackend: 'llamacpp', llamacppUrl: trim(url) };
}

export interface TestResult { ok: boolean; models: string[]; message: string }

/** Asks the service for its models with this key: proves the address and the key work. */
export async function testService(url: string, key: string, signal?: AbortSignal): Promise<TestResult> {
  const auth = authHeaderFromToken(key);
  try {
    const r = await http(`${trim(url)}/v1/models`, { headers: auth ? { authorization: auth } : {}, signal: timeoutSignal(15_000, signal) });
    if (r.status === 401 || r.status === 403) return { ok: false, models: [], message: 'The service refused this key. Check that you copied all of it, and that the account has credit.' };
    if (!r.ok) return { ok: false, models: [], message: `The service answered HTTP ${r.status}. Check the address.` };
    const j = (await r.json().catch(() => ({}))) as { data?: { id?: string }[] };
    const models = (j.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean).sort();
    return { ok: true, models, message: models.length ? `It works: ${models.length} model${models.length === 1 ? '' : 's'} available.` : 'It works.' };
  } catch (e) {
    return { ok: false, models: [], message: `Couldn’t reach the service: ${(e as Error).message}` };
  }
}
