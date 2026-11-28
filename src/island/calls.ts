// Calls (0.25): when a call or video call starts on this PC (Zoom, Teams, Discord, WhatsApp, a call in
// the browser…), the island asks once whether to write it down live. Nothing is heard before you say
// yes, and the question reminds you to tell the other people first: in many places, recording or
// transcribing a call needs everyone's agreement. Windows only for now (src-tauri/src/calls.rs).

import { useEffect, useState } from 'react';
import { invokeNative } from '../lib/bus';
import { isTauri } from '../lib/http';

export interface CallNow { app: string; since: number }

const EVERY = 4000;
/** A call has ended once the app has let go of the microphone this many checks in a row. */
const GONE_AFTER = 2;

/** The call on now (or null), checked every 4 s while `on`. */
export function useCallNow(on: boolean): CallNow | null {
  const [call, setCall] = useState<CallNow | null>(() => (typeof window !== 'undefined' ? (window as unknown as { __islandDemo?: { call?: CallNow } }).__islandDemo?.call ?? null : null));
  useEffect(() => {
    if (!on || !isTauri) return;
    let alive = true, misses = 0;
    const tick = () => void invokeNative<CallNow | null>('call_detect').then((c) => {
      if (!alive) return;
      if (c) { misses = 0; setCall((p) => (p && p.since === c.since && p.app === c.app ? p : c)); }
      else if (++misses >= GONE_AFTER) setCall(null);
    }).catch(() => undefined);
    tick();
    const t = setInterval(tick, EVERY);
    return () => { alive = false; clearInterval(t); };
  }, [on]);
  return call;
}

/** "Zoom" → "in Zoom"; "your browser" → "in your browser". */
export const callWhere = (app: string) => `in ${app}`;
