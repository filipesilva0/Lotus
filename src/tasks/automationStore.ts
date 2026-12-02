// 0.34 Automations and Phone on the Tasks page: the window's view of what the core keeps
// (core/src/automations.ts, core/src/phone.ts). The core owns the list; changes go to it over RPC and
// come back as { type: 'automations' } and { type: 'phone' } events.
//
// The main window also does two jobs for the core: "Remove the background" (the cut-out model runs in
// the window) and "Show a notification".

import { useSyncExternalStore } from 'react';
import { coreReady, onCoreEvent, rpc } from '../lib/core';
import { invokeNative } from '../lib/bus';
import { isTauri } from '../lib/http';
import { removeBackground } from '../images/removeBg';
import type { Automation, AutomationRun, PhoneApp, PhoneStatus } from './automations';

interface State { list: Automation[]; runs: AutomationRun[]; phone: PhoneStatus | null; ready: boolean; error: string | null; offline: boolean }
let state: State = { list: [], runs: [], phone: null, ready: false, error: null, offline: false };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };

let booted = false;
function boot() {
  if (booted) return;
  booted = true;
  void coreReady().then((info) => {
    if (!info) { set({ ready: true, offline: true }); return; }
    void refresh();
    onCoreEvent((e) => {
      const ev = e as unknown as { type: string; list?: Automation[]; runs?: AutomationRun[]; status?: PhoneStatus };
      if (ev.type === 'automations') set({ ...(ev.list ? { list: ev.list } : {}), ...(ev.runs ? { runs: ev.runs } : {}) });
      else if (ev.type === 'phone' && ev.status) set({ phone: ev.status });
      else if (ev.type === 'hello') void refresh();
    });
  });
}

async function refresh() {
  try {
    const [a, p] = await Promise.all([rpc<{ list: Automation[]; runs: AutomationRun[] }>('automations_get'), rpc<PhoneStatus>('phone_status')]);
    set({ list: a.list, runs: a.runs, phone: p, ready: true });
  } catch (e) { set({ ready: true, error: (e as Error).message }); }
}

export function useAutomations() {
  boot();
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => state);
}

export const automations = {
  /** Saves (adds when there is no id). Returns the saved one, or why not. */
  async save(a: Partial<Automation>): Promise<Automation | string> {
    try {
      const r = await rpc<Automation | { error: string }>('automation_save', { automation: a });
      if ('error' in r) return r.error;
      set({ list: state.list.some((x) => x.id === r.id) ? state.list.map((x) => (x.id === r.id ? r : x)) : [...state.list, r] });
      return r;
    } catch (e) { return (e as Error).message; }
  },
  async remove(id: string) { set({ list: state.list.filter((x) => x.id !== id) }); await rpc('automation_remove', { id }).catch(() => refresh()); },
  async run(id: string, text = ''): Promise<string | null> {
    try { const r = await rpc<{ error?: string }>('automation_run', { id, text }); return r?.error ?? null; } catch (e) { return (e as Error).message; }
  },
  stop(id: string) { void rpc('automation_stop', { id }).catch(() => undefined); },
};

export const phone = {
  async set(p: { telegram?: { on?: boolean; token?: string }; discord?: { on?: boolean; token?: string }; mode?: 'chat' | 'tools'; model?: string; guests?: boolean; voice?: 'auto' | 'always' | 'off' }) {
    try { set({ phone: await rpc<PhoneStatus>('phone_set', p) }); return null; } catch (e) { return (e as Error).message; }
  },
  /** 0.35.1: the chat models the bots can use, and the Chat model. */
  async models(): Promise<{ models: string[]; chat: string }> { try { return await rpc<{ models: string[]; chat: string }>('phone_models'); } catch { return { models: [], chat: '' }; } },
  async unpair(app: PhoneApp) { try { set({ phone: await rpc<PhoneStatus>('phone_unpair', { app }) }); } catch { /* shown on the next status */ } },
  async test(): Promise<string | null> {
    try { const r = await rpc<{ error?: string }>('phone_test'); return r?.error ?? null; } catch (e) { return (e as Error).message; }
  },
};

/** The main window's jobs for automations. Called once from App. */
export function startAutomationHelpers() {
  void coreReady().then((info) => {
    if (!info) return;
    onCoreEvent((e) => {
      const ev = e as unknown as { type: string; reqId?: string; title?: string; body?: string };
      if (ev.type === 'automation-notify' && isTauri) void invokeNative('notify_done', { title: ev.title ?? 'Lotus', body: ev.body ?? '' }).catch(() => undefined);
      if (ev.type === 'automation-bg' && ev.reqId) void cutOut(ev.reqId);
    });
  });
}

const busy = new Set<string>();
async function cutOut(reqId: string) {
  if (busy.has(reqId)) return;
  busy.add(reqId);
  try {
    const input = await rpc<{ name: string; b64: string } | { error: string }>('automation_bg_input', { reqId });
    if ('error' in input) return;
    const bytes = Uint8Array.from(atob(input.b64), (c) => c.charCodeAt(0));
    const type = /\.png$/i.test(input.name) ? 'image/png' : /\.webp$/i.test(input.name) ? 'image/webp' : /\.bmp$/i.test(input.name) ? 'image/bmp' : 'image/jpeg';
    const r = await removeBackground(new Blob([bytes], { type }), { signal: new AbortController().signal, onNote: () => undefined });
    const out = new Uint8Array(await r.blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode(...out.subarray(i, i + 0x8000));
    await rpc('automation_bg_done', { reqId, b64: btoa(bin) });
  } catch (e) {
    await rpc('automation_bg_done', { reqId, error: (e as Error).message || 'The background remover failed.' }).catch(() => undefined);
  } finally { busy.delete(reqId); }
}
