// 0.27 privacy mode in the core: one switch (Settings → Privacy, saved in lotus.settings.v1 as
// privacyMode) that stops every request leaving this computer or the home network. The core's network
// access all goes through `guardFetch`, so web search, cloud models, model and engine downloads, licence
// checks and remote tool servers are refused with one plain sentence.

import type { Db } from './db';
import { kvGet } from './kv';
import { isLocalUrl, PrivacyBlocked, privacyFromSettings } from '../../src/lib/netPolicy';

export { PrivacyBlocked, PRIVACY_BLOCKED, isLocalUrl } from '../../src/lib/netPolicy';

export const privacyOn = (db: Db): boolean => privacyFromSettings(kvGet(db, 'lotus.settings.v1'));

const urlOf = (input: unknown): string => typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url?: string })?.url ?? '';

/** A fetch that refuses anything but this computer and the home network while `on()` says so. */
export function guardFetch(on: () => boolean, base: typeof fetch = fetch): typeof fetch {
  const f = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = urlOf(input);
    if (on() && !isLocalUrl(url)) throw new PrivacyBlocked(url);
    return base(input as never, init);
  }) as typeof fetch;
  return f;
}

/** Tool groups that need the internet; privacy mode leaves them out of every run. */
export const ONLINE_TOOL = (name: string) => name.startsWith('web.') || name.startsWith('browser.') || name === 'git.pr';
