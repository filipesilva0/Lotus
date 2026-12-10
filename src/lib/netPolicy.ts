// 0.27 privacy mode: which addresses count as "this computer or your home network" (pure, shared by
// the app and the core, tested in core/test/v027-safety.test.ts).
//
// With privacy mode on, Lotus only talks to these. Everything else (web search, cloud models, model and
// engine downloads, update checks, licence checks, crash reports) is refused before it leaves the PC.

/** The one sentence every refused request says. */
export const PRIVACY_BLOCKED = 'Privacy mode is on, so Lotus didn’t go online. Turn it off in Settings → Privacy to use the internet again.';

export class PrivacyBlocked extends Error {
  constructor(public readonly url = '') { super(PRIVACY_BLOCKED); this.name = 'PrivacyBlocked'; }
}

const ipv4 = (h: string) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return m ? m.slice(1).map(Number) : null;
};

/** Is this host on this computer or the local network (loopback, private ranges, link-local, .local names)? */
export function isLocalHost(hostRaw: string): boolean {
  const h = String(hostRaw ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true;
  // A single-label name ("nas", "desktop-pc") is a computer on the home network, never a public site.
  if (!h.includes('.') && !h.includes(':')) return true;
  const v4 = ipv4(h);
  if (v4) {
    const [a, b] = v4;
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 0 || (a === 100 && b >= 64 && b <= 127);
  }
  if (h.includes(':')) {
    if (h === '::1' || h === '::') return true;
    if (/^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h)) return true; // unique-local, link-local
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isLocalHost(mapped[1]);
  }
  return false;
}

/** May a request to this address go out? Relative addresses and app-internal schemes are always local. */
export function isLocalUrl(url: string): boolean {
  const s = String(url ?? '').trim();
  if (!s) return true;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) return true; // relative: the app's own pages
  let u: URL;
  try { u = new URL(s); } catch { return false; }
  if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'tauri:' || u.protocol === 'asset:' || u.protocol === 'file:') return true;
  if (u.hostname === 'tauri.localhost' || u.hostname === 'asset.localhost' || u.hostname === 'ipc.localhost') return true;
  return isLocalHost(u.hostname);
}

/** Native (Rust) commands that go online: model and installer downloads, and the updater. */
export const ONLINE_COMMANDS = new Set(['download_start', 'installer_download', 'update_check', 'update_install', 'rollback_check', 'rollback_install']);

/** Reads privacy mode from the saved settings JSON (lotus.settings.v1). */
export function privacyFromSettings(json: string | null | undefined): boolean {
  if (!json) return false;
  try { return (JSON.parse(json) as { privacyMode?: unknown }).privacyMode === true; } catch { return false; }
}
