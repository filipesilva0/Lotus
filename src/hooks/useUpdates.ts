import { privacyOn } from '../lib/privacy';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UpdateInfo, checkForUpdate, installUpdate, onUpdateProgress, updatesSupported, currentVersion,
  PreviousRelease, findPreviousVersion, installPreviousVersion,
} from '../services/updateService';
import { appPaths } from '../services/engineControl';
import { kv } from '../lib/store';

export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'current'; checkedAt: number }
  | { kind: 'available'; info: UpdateInfo }
  | { kind: 'installing'; downloaded: number; total: number | null; target?: string }
  | { kind: 'error'; message: string };

/** Going back to the previous version (user, 2026-12-10). GitHub is asked only when the user presses. */
export type RollbackState =
  | { kind: 'idle' }
  | { kind: 'looking' }
  | { kind: 'found'; info: PreviousRelease }
  | { kind: 'none' }
  | { kind: 'error'; message: string };

const PREF_KEY = 'lotus.updates.v1';
const loadAuto = (): boolean => {
  try { return JSON.parse(kv.getItem(PREF_KEY) || '{}').autoCheck === true; } catch { return false; }
};

/** Update state for the whole studio window. Network is touched only by check() / install(). */
export function useUpdates() {
  const [state, setState] = useState<UpdateState>({ kind: 'idle' });
  const [version, setVersion] = useState<string | null>(null);
  const [portable, setPortable] = useState(false);
  // Microsoft Store copy: the Store updates it, so the panel only says so (src-tauri/src/updates.rs).
  const [store, setStore] = useState(false);
  const [autoCheck, setAutoCheckState] = useState(loadAuto);
  const [rollback, setRollback] = useState<RollbackState>({ kind: 'idle' });
  const busy = useRef(false);

  useEffect(() => {
    void currentVersion().then(setVersion);
    void appPaths().then((p) => { setPortable(!!p?.portable); setStore(!!p?.store); });
  }, []);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ kind: 'checking' });
    try {
      const info = await checkForUpdate();
      setState(info ? { kind: 'available', info } : { kind: 'current', checkedAt: Date.now() });
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
    } finally {
      busy.current = false;
    }
  }, []);

  const install = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setState({ kind: 'installing', downloaded: 0, total: null });
    const off = await onUpdateProgress((p) => setState({ kind: 'installing', ...p }));
    try {
      await installUpdate(); // normally never returns: the installer closes Lotus and reopens it
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message });
    } finally {
      off();
      busy.current = false;
    }
  }, []);

  const findPrevious = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setRollback({ kind: 'looking' });
    try {
      const info = await findPreviousVersion();
      setRollback(info ? { kind: 'found', info } : { kind: 'none' });
    } catch (e) {
      setRollback({ kind: 'error', message: (e as Error).message });
    } finally {
      busy.current = false;
    }
  }, []);

  const cancelRollback = useCallback(() => setRollback({ kind: 'idle' }), []);

  const goBack = useCallback(async (target: string) => {
    if (busy.current) return;
    busy.current = true;
    setState({ kind: 'installing', downloaded: 0, total: null, target });
    const off = await onUpdateProgress((p) => setState({ kind: 'installing', ...p, target }));
    try {
      await installPreviousVersion(target); // normally never returns: Lotus closes and reopens on the older version
    } catch (e) {
      setState({ kind: 'idle' });
      setRollback({ kind: 'error', message: (e as Error).message });
    } finally {
      off();
      busy.current = false;
    }
  }, []);

  const setAutoCheck = useCallback((v: boolean) => {
    kv.setItem(PREF_KEY, JSON.stringify({ autoCheck: v }));
    setAutoCheckState(v);
  }, []);

  // Optional check shortly after launch (off by default: it is the one request Lotus makes to GitHub).
  useEffect(() => {
    if (!updatesSupported || !autoCheck || privacyOn()) return; // 0.27: privacy mode: no update checks
    const t = setTimeout(() => void appPaths().then((p) => { if (!p?.store) void check(); }), 4000);
    return () => clearTimeout(t);
    // run once per launch, not whenever the toggle flips later
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    state, version, portable, store, autoCheck, setAutoCheck, check, install, supported: updatesSupported,
    rollback, findPrevious, cancelRollback, goBack,
  };
}

export type Updates = ReturnType<typeof useUpdates>;
