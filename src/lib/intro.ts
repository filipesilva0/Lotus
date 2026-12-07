/**
 * Whether this PC has already seen the start-up bloom (0.45). Kept in the window's own browser
 * storage, not lotus.db, because it is read before the core has answered. The name has no `lotus.`
 * prefix on purpose, so it stays out of Lotus's saved data and backups.
 */
const KEY = 'lotusIntroSeen';

export function introSeen(): boolean {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1'; } catch { return true; }
}

export function markIntroSeen(): void {
  try { localStorage.setItem(KEY, '1'); } catch { /* storage blocked: the bloom plays again next time, which is harmless */ }
}
