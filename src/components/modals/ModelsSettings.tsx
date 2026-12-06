// Settings → Models (0.28.0, Model control centre): presets, cloud models with your own key and the
// local API for other apps, in one simple pane outside Advanced mode.

import React, { useCallback, useEffect, useState } from 'react';
import { Check, Cloud, Copy, Globe, Plus, Trash2 } from 'lucide-react';
import type { LotusSettings } from '../../types/lotus';
import { Toggle } from '../common/Toggle';
import { Banner, Btn, IconBtn, InfoNote, Select, TextInput, cx, useFlash } from '../common/ui';
import { kv } from '../../lib/store';
import { rpc } from '../../lib/core';
import { confirmAlert, offerUndo } from '../common/Alerts';
import { putBack, takeOut } from '../../lib/undoList';
import { uid } from '../../lib/persist';
import { allProviders, cleanServiceUrl, cloudKey, migrateCloudKey, providerFor, setCloudKey, testService, serviceSettings, type CloudProvider, type TestResult } from '../../services/cloud';
import { cleanPresets, presetWhere, type ModelPreset } from '../../chat/presets';
import { THINK_LEVELS } from '../../chat/thinkLevel';
import { prettyModelName } from '../../models/names';
import { allPersonalities } from '../../chat/personalities';
import { useBuiltins } from '../../lib/builtins';
import { ctxText, newShareKey, readShareSettings, refreshShare, saveShareSettings, SHARE_CTX_CHOICES, useShare, type FirewallStatus, type ShareSettings } from '../../lib/share';

interface P { settings: LotusSettings; onUpdateSettings: (p: Partial<LotusSettings>) => void }

const Section: React.FC<{ title: string; hint: React.ReactNode; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section aria-label={title} className="py-4 border-b border-[var(--sep)] last:border-b-0 space-y-3">
    <div>
      <h3 className="text-[13px] font-semibold">{title}</h3>
      <p className="text-[12px] text-[var(--color-text-muted)] leading-snug mt-0.5">{hint}</p>
    </div>
    {children}
  </section>
);

// ── Presets ──────────────────────────────────────────────────────────────

const ctxLabel = (c: ModelPreset['context']) => (c === 'auto' ? 'Auto memory' : `${Math.round(c / 1024)}K memory`);

export const PresetsSection: React.FC<P> = ({ settings: s, onUpdateSettings: set }) => {
  const list = cleanPresets(s.modelPresets);
  const personalities = allPersonalities(s.personalities);
  const save = (l: ModelPreset[]) => set({ modelPresets: l });
  const rename = (id: string, name: string) => save(list.map((p) => (p.id === id ? { ...p, name: name.trim().slice(0, 40) || p.name } : p)));
  return (
    <Section title="Presets" hint="A preset keeps a model, its settings and a personality under one name, like “Fast coder” or “Careful writer”. Save one from the Preset button next to the message box, then switch between them there.">
      {!list.length && <p className="text-[12px] text-[var(--color-text-muted)]">No presets yet. In Chat, pick a model and settings you like, then choose Preset → Save as a preset.</p>}
      {list.length > 0 && (
        <ul className="divide-y divide-[var(--sep)] rounded-[10px] border border-[var(--sep)]">
          {list.map((p) => {
            const pers = personalities.find((x) => x.id === p.personalityId);
            const cloud = p.backend === 'llamacpp' && !!p.url && !/^https?:\/\/(127\.|localhost)/.test(p.url);
            return (
              <li key={p.id} className="px-3 py-2 flex items-center gap-3">
                {cloud ? <Cloud className="w-4 h-4 shrink-0 text-[var(--c-orange)]" aria-label="Cloud model" /> : <Globe className="w-4 h-4 shrink-0 text-[var(--color-text-muted)] opacity-0" aria-hidden="true" />}
                <div className="min-w-0 flex-1">
                  <input aria-label={`Name of preset ${p.name}`} defaultValue={p.name} onBlur={(e) => rename(p.id, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                    className="w-full bg-transparent text-[13px] font-medium rounded-[4px] px-1 -mx-1 hover:bg-[var(--hover)] focus:bg-[var(--hover)] focus:outline-none" />
                  <p className="text-[12px] text-[var(--color-text-muted)] truncate">
                    {prettyModelName(p.model) || 'No model'} · {presetWhere(p, (u) => providerFor(u, s.cloudProviders)?.name)} · Thinking {THINK_LEVELS.find((l) => l.id === p.thinkLevel)?.label ?? 'Off'} · {ctxLabel(p.context)} · Temperature {p.temperature.toFixed(1)}{pers ? ` · ${pers.name}` : ''}
                  </p>
                </div>
                {s.activePresetId === p.id && <span className="text-[12px] text-[var(--color-accent-vibrant)] font-medium">In use</span>}
                <IconBtn label={`Delete preset ${p.name}`} onClick={() => { const { rest, index } = takeOut(list, p.id); save(rest); offerUndo(`${p.name} deleted`, () => save(putBack(rest, p, index)), () => undefined); }}><Trash2 className="w-3.5 h-3.5" /></IconBtn>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
};

// ── Cloud models with your own key ───────────────────────────────────────

export const CloudSection: React.FC<P> = ({ settings: s, onUpdateSettings: set }) => {
  const providers = allProviders(s.cloudProviders);
  useEffect(() => { if (s.llmBackend === 'llamacpp') migrateCloudKey(s.llamacppUrl); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const current = s.llmBackend === 'llamacpp' ? providerFor(s.llamacppUrl, s.cloudProviders) : undefined;
  const [pid, setPid] = useState(current?.id ?? providers[0].id);
  const p = providers.find((x) => x.id === pid) ?? providers[0];
  const [key, setKey] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [addr, setAddr] = useState('');
  const saved = !!cloudKey(p.url);
  useEffect(() => { setKey(''); setResult(null); }, [pid]);
  const test = async () => { setTesting(true); setResult(null); setResult(await testService(p.url, key.trim() || cloudKey(p.url))); setTesting(false); };
  const keep = () => { if (key.trim()) setCloudKey(p.url, key.trim()); setKey(''); };
  const use = () => { keep(); set(serviceSettings(p.url)); };
  const addProvider = () => {
    const url = cleanServiceUrl(addr);
    if (!url || !name.trim()) return;
    const c: CloudProvider = { id: uid('svc'), name: name.trim().slice(0, 40), url };
    set({ cloudProviders: [...(s.cloudProviders ?? []), c] });
    setPid(c.id); setAdding(false); setName(''); setAddr('');
  };
  const removeProvider = (c: CloudProvider) => {
    set({ cloudProviders: (s.cloudProviders ?? []).filter((x) => x.id !== c.id), ...(current?.id === c.id ? { llmBackend: 'builtin' as const } : {}) });
    setCloudKey(c.url, '');
    setPid(providers[0].id);
  };
  const addrOk = !addr.trim() || !!cleanServiceUrl(addr);
  return (
    <Section title="Cloud models with your own key" hint="Chat with a cloud model through your own account. Your messages go to that service and it bills you directly; Lotus never sees or keeps a copy. Each key stays on this PC, and backups leave keys out unless you ask.">
      {current ? (
        <Banner tone="warn" action={<Btn size="sm" onClick={() => set({ llmBackend: 'builtin', activePresetId: '' })}>Back to this PC</Btn>}>
          Chat uses {current.name}{cloudKey(current.url) ? ' with your key' : ' (no key saved yet)'}. Messages leave this PC. Pick a model next to the message box.
        </Banner>
      ) : null}
      <div className="flex gap-2 flex-wrap items-center">
        <div className="w-44 shrink-0"><Select aria-label="Cloud service" value={p.id} onChange={(e) => setPid(e.target.value)}>
          {providers.map((x) => <option key={x.id} value={x.id}>{x.name}{cloudKey(x.url) ? ' ✓' : ''}</option>)}
        </Select></div>
        <div className="flex-1 min-w-[200px]"><TextInput type="password" aria-label={`${p.name} API key`} placeholder={saved ? 'Key saved. Paste a new one to replace it' : `${p.name} API key`} value={key} onChange={(e) => { setKey(e.target.value); setResult(null); }} autoComplete="off" spellCheck={false} /></div>
        <Btn loading={testing} disabled={!key.trim() && !saved} onClick={() => void test()}>Test</Btn>
        <Btn variant="primary" disabled={!key.trim() && !saved} onClick={use}>{current?.id === p.id ? 'Save key' : 'Use for chat'}</Btn>
      </div>
      {result && <p role="status" className={cx('text-[12px] flex items-start gap-1.5', result.ok ? 'text-[var(--c-green)]' : 'text-[var(--c-red)]')}>{result.ok && <Check className="w-3.5 h-3.5 mt-px shrink-0" />}<span>{result.message}{result.ok && result.models.length ? <span className="text-[var(--color-text-muted)]"> For example {result.models.slice(0, 4).join(', ')}.</span> : null}</span></p>}
      <p className="text-[12px] text-[var(--color-text-muted)]">
        {p.keys ? <>Get a key at <span className="font-mono">{p.keys}</span>. </> : <>Address: <span className="font-mono">{p.url}</span>. </>}
        {saved && <button type="button" className="font-medium text-[var(--color-accent-vibrant)] hover:underline" onClick={() => { setCloudKey(p.url, ''); setResult(null); setKey(''); }}>Forget this key</button>}
        {p.custom && <button type="button" className="ml-3 font-medium text-[var(--c-red)] hover:underline" onClick={() => removeProvider(p)}>Remove {p.name}</button>}
      </p>
      {adding ? (
        <div className="space-y-2 rounded-[10px] border border-[var(--sep)] p-3">
          <div className="flex gap-2 flex-wrap">
            <div className="w-44 shrink-0"><TextInput aria-label="Service name" placeholder="Name, e.g. Together" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div className="flex-1 min-w-[220px]"><TextInput aria-label="Service address" className="font-mono" placeholder="https://api.example.com" value={addr} onChange={(e) => setAddr(e.target.value)} /></div>
          </div>
          {!addrOk && <p className="text-[12px] text-[var(--c-red)]">Use the https address of the service (keys are never sent without encryption).</p>}
          <p className="text-[12px] text-[var(--color-text-muted)]">Any service that speaks the OpenAI-style API works. Lotus adds /v1/chat/completions to the address.</p>
          <div className="flex gap-2 justify-end">
            <Btn variant="ghost" onClick={() => setAdding(false)}>Cancel</Btn>
            <Btn variant="primary" disabled={!name.trim() || !cleanServiceUrl(addr)} onClick={addProvider}>Add service</Btn>
          </div>
        </div>
      ) : <Btn size="sm" variant="ghost" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => setAdding(true)}>Add another service</Btn>}
    </Section>
  );
};

// ── Local API ────────────────────────────────────────────────────────────

export const LOCAL_API_KEY = 'lotus.localApi.v1';
interface LocalApiSettings { enabled: boolean; port: number; key: string; ollama: boolean }
interface LocalApiStatus { enabled: boolean; running: boolean; port: number; url: string; ollama?: boolean; ollamaUrl?: string; error?: string }

const newKey = () => {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return `lotus-${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
};
const readApi = (): LocalApiSettings => {
  try { const s = JSON.parse(kv.getItem(LOCAL_API_KEY) || '{}'); return { enabled: s.enabled === true, port: typeof s.port === 'number' ? s.port : 11470, key: typeof s.key === 'string' ? s.key : '', ollama: s.ollama === true }; }
  catch { return { enabled: false, port: 11470, key: '', ollama: false }; }
};

const CopyRow: React.FC<{ label: string; shown: string; value: string; extra?: React.ReactNode }> = ({ label, shown, value, extra }) => {
  const [copied, flash] = useFlash();
  return (
    <div className="flex items-center gap-2">
      <span className="text-[12px] w-24 shrink-0 text-[var(--color-text-muted)]">{label}</span>
      <code className="flex-1 min-w-0 text-[12px] font-mono truncate">{shown}</code>
      <IconBtn label={copied ? 'Copied' : `Copy ${label.toLowerCase()}`} onClick={() => { void navigator.clipboard.writeText(value).then(flash).catch(() => undefined); }}><Copy className="w-3.5 h-3.5" /></IconBtn>
      {extra}
    </div>
  );
};

export const LocalApiSection: React.FC = () => {
  const [s, setS] = useState<LocalApiSettings>(readApi);
  const [st, setSt] = useState<LocalApiStatus | null>(null);
  const refresh = useCallback(() => { rpc<LocalApiStatus>('local_api_status').then(setSt).catch(() => undefined); }, []);
  useEffect(() => { refresh(); }, [refresh]);
  const save = (p: Partial<LocalApiSettings>) => {
    const n = { ...s, ...p };
    if (n.enabled && n.key.length < 16) n.key = newKey();
    setS(n); kv.setItem(LOCAL_API_KEY, JSON.stringify(n)); setTimeout(refresh, 400);
  };
  const url = st?.url ?? `http://127.0.0.1:${s.port}/v1`;
  const base = st?.ollamaUrl ?? `http://127.0.0.1:${s.port}`;
  return (
    <Section title="Let other apps use Lotus" hint="Editors, note apps and scripts on this PC can use Lotus's chat model, the way they would use OpenAI or Ollama. Only this PC can reach it; web pages can't.">
      <div className="flex items-center justify-between gap-4">
        <span className="text-[13px]">Local API</span>
        <Toggle checked={s.enabled} onChange={(v) => save({ enabled: v })} ariaLabel="Turn on the local API" />
      </div>
      {s.enabled && (
        <div className="space-y-2">
          <CopyRow label="OpenAI address" shown={url} value={url} />
          <CopyRow label="Key" shown={s.key ? `${s.key.slice(0, 10)}…${s.key.slice(-4)}` : '—'} value={s.key} extra={<Btn size="sm" variant="ghost" onClick={() => save({ key: newKey() })}>New key</Btn>} />
          <div className="flex items-center gap-2">
            <span className="text-[12px] w-24 shrink-0 text-[var(--color-text-muted)]">Port</span>
            <div className="w-28"><TextInput aria-label="Port" inputMode="numeric" value={String(s.port)} onChange={(e) => { const n = Number(e.target.value.replace(/\D/g, '')); if (n >= 1024 && n <= 65535) save({ port: n }); else setS({ ...s, port: n }); }} /></div>
          </div>
          <div className="flex items-start justify-between gap-4 pt-2">
            <div><span className="text-[13px] block">Answer like Ollama too</span>
              <span className="text-[12px] text-[var(--color-text-muted)] leading-snug block">For apps that only know Ollama. Point them at <span className="font-mono">{base}</span>. Ollama apps can't send a key, so with this on any program on this PC can chat through Lotus.</span></div>
            <Toggle checked={s.ollama} onChange={(v) => save({ ollama: v })} ariaLabel="Answer like Ollama too" />
          </div>
          {st?.error ? <Banner tone="error">{st.error}</Banner> : st?.running ? <p className="text-[12px] text-[var(--color-text-muted)]">Running. Apps use the model chosen in Lotus unless they name another.</p> : null}
        </div>
      )}
    </Section>
  );
};

// ── Share chat with my network (0.42) ───────────────────────────────────

export const ShareSection: React.FC<P> = ({ settings, onUpdateSettings }) => {
  const [s, setS] = useState<ShareSettings>(readShareSettings);
  const st = useShare();
  const bi = useBuiltins();
  const chatModels = bi.models.filter((m) => m.kind === 'chat' && m.gguf);
  const builtin = settings.llmBackend === 'builtin';
  const [fw, setFw] = useState<FirewallStatus | null>(null);
  const [fwBusy, setFwBusy] = useState(false);
  const checkFirewall = useCallback(() => { rpc<FirewallStatus>('share_firewall').then(setFw).catch(() => undefined); }, []);
  useEffect(() => { if (s.enabled) checkFirewall(); }, [s.enabled, s.port, checkFirewall]);
  const save = (p: Partial<ShareSettings>) => {
    const n = { ...s, ...p };
    if (n.enabled && n.key.length < 32) n.key = newShareKey();
    if (n.enabled && !chatModels.some((m) => m.id === n.model)) n.model = chatModels.find((m) => m.id === settings.selectedModel)?.id ?? chatModels[0]?.id ?? '';
    setS(n); saveShareSettings(n);
    // Lotus's own chats use the shared model while sharing is on.
    if (n.enabled && n.model && settings.selectedModel !== n.model) onUpdateSettings({ selectedModel: n.model });
    setTimeout(() => void refreshShare(), 400);
  };
  const allow = async () => {
    setFwBusy(true);
    try { setFw(await rpc<FirewallStatus>('share_firewall_allow')); } catch { /* shown by the check */ } finally { setFwBusy(false); }
  };
  const newKey = () => void confirmAlert({ title: 'Make a new key?', message: 'The other computer stops getting in until you paste the new key into it.', confirm: 'New Key' }).then((ok) => { if (ok) save({ key: newShareKey() }); });
  const state = st?.enabled ? st.state : 'off';
  const ctxs = SHARE_CTX_CHOICES.includes(s.ctx) ? SHARE_CTX_CHOICES : [...SHARE_CTX_CHOICES, s.ctx].sort((a, b) => a - b);
  return (
    <Section title="Share chat with my network" hint="Another computer on your network or on Tailscale (a clinic server, a second PC) can use Lotus's chat model the way it would use OpenAI. While this is on, Lotus keeps the model loaded, and its own chats use the same model.">
      <div className="flex items-center justify-between gap-4">
        <span className="text-[13px]">Share chat with my network</span>
        <Toggle checked={s.enabled} disabled={!builtin && !s.enabled} onChange={(v) => save({ enabled: v })} ariaLabel="Share chat with my network" />
      </div>
      {!builtin && <Banner tone="info">Sharing uses Lotus's own chat engine. Pick Lotus as the chat engine in Settings → Engines first.</Banner>}
      {s.enabled && !chatModels.length && <Banner tone="warn">There is no chat model to share yet. Download one above, in the model library.</Banner>}
      {s.enabled && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-[12px] w-24 shrink-0 text-[var(--color-text-muted)]">Model</span>
            <div className="flex-1 min-w-0"><Select aria-label="Model to share" value={s.model} onChange={(e) => save({ model: e.target.value })}>
              {chatModels.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
            </Select></div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[12px] w-24 shrink-0 text-[var(--color-text-muted)]">Port</span>
            <div className="w-28"><TextInput aria-label="Port to share on" inputMode="numeric" value={String(s.port)} onChange={(e) => { const n = Number(e.target.value.replace(/\D/g, '')); if (n >= 1024 && n <= 65535) save({ port: n }); else setS({ ...s, port: n }); }} /></div>
            <span className="inline-flex items-center gap-2 ml-3 text-[12px] text-[var(--color-text-muted)]">Context</span>
            <div className="w-36"><Select aria-label="Context to share" value={String(s.ctx)} onChange={(e) => save({ ctx: Number(e.target.value) })}>
              {ctxs.map((c) => <option key={c} value={c}>{ctxText(c)}</option>)}
            </Select></div>
          </div>
          {state === 'ready' && <p className="text-[12px] text-[var(--color-text-muted)]" role="status">Running: {prettyModelName(st!.model) || st!.model}, {ctxText(st!.ctx)}, port {st!.port}.{st!.restarts ? ` Started again ${st!.restarts === 1 ? 'once' : `${st!.restarts} times`} after it stopped on its own.` : ''}</p>}
          {state === 'starting' && <p className="text-[12px] text-[var(--color-text-muted)]" role="status">Loading the model…</p>}
          {state === 'paused' && <Banner tone="warn">Paused while images are made. Sharing starts again by itself when they are done.</Banner>}
          {state === 'error' && st?.error && <Banner tone="error">{st.error} Lotus keeps trying.</Banner>}
          <p className="text-[12px] text-[var(--color-text-muted)] leading-snug pt-1">In the other computer's app, use one of these as the server address (OpenAI-compatible) and the key as its API key.</p>
          {(st?.addresses ?? []).map((a) => <CopyRow key={a.ip} label={a.kind === 'tailscale' ? 'Tailscale' : 'This network'} shown={a.url} value={a.url} />)}
          {st && !st.addresses.length && <p className="text-[12px] text-[var(--color-text-muted)]">No network address found. Connect this computer to Wi-Fi, Ethernet or Tailscale.</p>}
          <CopyRow label="Key" shown={s.key ? `${s.key.slice(0, 8)}…${s.key.slice(-4)}` : '—'} value={s.key} extra={<Btn size="sm" variant="ghost" onClick={newKey}>New Key</Btn>} />
          {fw?.windows && (
            <div className="pt-2 space-y-1.5">
              {fw.blocked
                ? <Banner tone="error">Windows Firewall blocks llama-server, so other computers can't get in. Open Windows Security → Firewall &amp; network protection → Allow an app through firewall, and tick Private for llama-server.</Banner>
                : fw.allowed
                  ? <p className="text-[12px] text-[var(--color-text-muted)]">Windows Firewall lets other computers on private networks in on port {s.port}.</p>
                  : <div className="flex items-start justify-between gap-4">
                      <span className="text-[12px] text-[var(--color-text-muted)] leading-snug">Windows Firewall may stop the other computer. When Windows asks about llama-server, tick Private networks and click Allow. Or let Lotus add a rule for port {s.port} on private networks (Windows asks for permission once).</span>
                      <Btn size="sm" loading={fwBusy} onClick={() => void allow()}>Allow Through Firewall</Btn>
                    </div>}
              {fw.error && <p className="text-[12px] text-[var(--color-text-muted)]">{fw.error}</p>}
            </div>
          )}
          <InfoNote title="The other computer comes first">While sharing is on, Chat, Work and Tasks use only this model, with at most its context.{st?.pausesImages ? ' Making images on this graphics card pauses sharing until they are done, and Lotus asks before it does.' : ''} Sharing stops when Lotus is closed; turn on Start with Windows to keep it available.</InfoNote>
        </div>
      )}
    </Section>
  );
};

export const ModelsSettingsPanel: React.FC<P> = (p) => (
  <div>
    <PresetsSection {...p} />
    <CloudSection {...p} />
    <LocalApiSection />
    <ShareSection {...p} />
  </div>
);
