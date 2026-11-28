// 0.27 privacy mode in the app: one switch (Settings → Privacy) that keeps Lotus off the internet. Every
// request the app makes goes through lib/http.ts and native commands through lib/bus.ts; both ask here
// first. The core checks the same switch for its own requests (core/src/privacy.ts).

import { useEffect, useState } from 'react';
import { kv } from './store';
import { isLocalUrl, ONLINE_COMMANDS, PrivacyBlocked, privacyFromSettings } from './netPolicy';

export { PRIVACY_BLOCKED, PrivacyBlocked } from './netPolicy';

/** Is privacy mode on right now (read from the saved settings, so every window agrees)? */
export const privacyOn = (): boolean => { try { return privacyFromSettings(kv.getItem('lotus.settings.v1')); } catch { return false; } };

/** Throws PrivacyBlocked when privacy mode is on and the address is on the internet. */
export function checkUrl(url: string): void {
  if (privacyOn() && !isLocalUrl(url)) throw new PrivacyBlocked(url);
}

/** Throws PrivacyBlocked for a native command that goes online (downloads, the updater). */
export function checkCommand(cmd: string): void {
  if (ONLINE_COMMANDS.has(cmd) && privacyOn()) throw new PrivacyBlocked(cmd);
}

export const isPrivacyBlocked = (e: unknown) => e instanceof PrivacyBlocked || (e as Error)?.name === 'PrivacyBlocked';

/** React: privacy mode, following changes from any window. */
export function usePrivacy(): boolean {
  const [on, setOn] = useState(privacyOn);
  useEffect(() => {
    const sync = () => setOn(privacyOn());
    const t = setInterval(sync, 1500);
    window.addEventListener('storage', sync);
    window.addEventListener('lotus:settings', sync);
    return () => { clearInterval(t); window.removeEventListener('storage', sync); window.removeEventListener('lotus:settings', sync); };
  }, []);
  return on;
}
