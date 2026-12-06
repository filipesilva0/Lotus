// 0.42 Share chat with my network, as the windows see it: a live copy of the core's sharing status
// (core/src/engines/share.ts, Builtins.applyShare). The settings themselves are kv `lotus.share.v1`;
// the core starts, restarts or stops the shared llama-server whenever they change.

import { useEffect, useSyncExternalStore } from 'react';
import { coreReady, onCoreEvent, rpc } from './core';
import { kv } from './store';
import { hasLiveSettings, liveSettings } from './liveSettings';

export const SHARE_KEY = 'lotus.share.v1';
export const SHARE_PORT = 8081;
export const SHARE_CTX = 32768;
export const SHARE_CTX_CHOICES = [8192, 16384, 32768, 65536];

export interface ShareSettings { enabled: boolean; model: string; port: number; key: string; ctx: number }
export interface ShareAddress { kind: 'lan' | 'tailscale'; name: string; ip: string; url: string }
export interface ShareStatus {
  enabled: boolean; state: 'off' | 'starting' | 'ready' | 'paused' | 'error'; model: string; port: number; ctx: number;
  addresses: ShareAddress[]; error?: string; pausesImages: boolean; restarts: number;
}
export interface FirewallStatus { windows: boolean; allowed: boolean; blocked: boolean; error?: string }

/** A new key: 32 random bytes as hex (the core makes one too if it finds none). */
export function newShareKey(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function readShareSettings(): ShareSettings {
  try {
    const s = JSON.parse(kv.getItem(SHARE_KEY) || '{}');
    return {
      enabled: s.enabled === true, model: typeof s.model === 'string' ? s.model : '', key: typeof s.key === 'string' ? s.key : '',
      port: typeof s.port === 'number' && s.port >= 1024 && s.port <= 65535 ? s.port : SHARE_PORT,
      ctx: typeof s.ctx === 'number' && s.ctx >= 4096 ? s.ctx : SHARE_CTX,
    };
  } catch { return { enabled: false, model: '', port: SHARE_PORT, key: '', ctx: SHARE_CTX }; }
}
export function saveShareSettings(s: ShareSettings) { kv.setItem(SHARE_KEY, JSON.stringify(s)); }

let status: ShareStatus | null = null;
const subs = new Set<() => void>();
const set = (s: ShareStatus | null) => { status = s; subs.forEach((f) => f()); };
let started = false;

export function refreshShare(): Promise<void> {
  return coreReady().then((c) => (c ? rpc<ShareStatus>('share_status').then(set) : undefined)).catch(() => undefined);
}
function start() {
  if (started) return;
  started = true;
  void refreshShare();
  onCoreEvent((e) => {
    if (e.type === 'share') set(e.status as ShareStatus);
    else if (e.type === 'kv' && SHARE_KEY in e.set) void refreshShare();
  });
}

/** The core's sharing status (null until it answered, or without a core). */
export function useShare(): ShareStatus | null {
  useEffect(start, []);
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => status, () => status);
}
export const shareNow = () => status;

/**
 * While sharing is on and Lotus's own engine runs chat, the shared model is the only one: what pickers
 * should show as the one model to pick (null when every model can be picked).
 */
export function sharedChatModel(s: ShareStatus | null = status): string | null {
  if (!s?.enabled || !s.model) return null;
  try { if ((hasLiveSettings() ? liveSettings().llmBackend : JSON.parse(kv.getItem('lotus.settings.v1') || '{}').llmBackend ?? 'builtin') !== 'builtin') return null; } catch { /* Lotus's engine */ }
  return s.model;
}

export const ctxText = (n: number) => `${Math.round(n / 1024)}K tokens`;
