// 0.39 (critique #12): Lotus's own chat engine wants a key that changes every time Lotus starts, so a web
// page can't use it behind your back. The core hands the key over with the engine's address; the app
// keeps it here, and every request to that address carries it (lib/http.ts → engineConfig.authHeaderFor).

const keys = new Map<string, string>();
const originOf = (url: string) => { try { return new URL(url).origin; } catch { return ''; } };

/** The core started (or reused) an engine at this address that wants this key. */
export function rememberEngineKey(url: string, key: string | undefined): void {
  const o = originOf(url);
  if (o && key) keys.set(o, key);
}
/** The key for a request to this address, when it is one of Lotus's own engines. */
export function builtinKeyFor(url: string): string | null { return keys.get(originOf(url)) ?? null; }
