// Settings → Advanced (0.18.0): the enthusiast tools, all free. MCP tool servers (cloud keys and the local
// API moved to Settings → Models in 0.28.0). Shown when Advanced mode is on (Settings → General).

import React, { useCallback, useEffect, useState } from 'react';
import { Plus, RotateCw, Trash2 } from 'lucide-react';
import { LotusSettings } from '../../types/lotus';
import { Toggle } from '../common/Toggle';
import { Btn, IconBtn, Select, TextInput } from '../common/ui';
import { kv } from '../../lib/store';
import { onCoreEvent, rpc } from '../../lib/core';
import { offerUndo } from '../common/Alerts';
import { putBack, takeOut } from '../../lib/undoList';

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

// 0.28.0: cloud keys and the local API moved to Settings → Models (ModelsSettings.tsx), outside Advanced.
export { CLOUD_PROVIDERS, providerFor } from '../../services/cloud';

// ── MCP tool servers ─────────────────────────────────────────────────────

export const MCP_KEY = 'lotus.mcp.v1';
export interface McpServerConfig { id: string; name: string; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; enabled?: boolean }
interface McpStatus { id: string; name: string; enabled: boolean; state: 'off' | 'starting' | 'ready' | 'error'; tools: string[]; error?: string }

/** `npx -y "@scope/server" --dir "C:\My Files"` → ['npx', '-y', '@scope/server', '--dir', 'C:\My Files']. */
export function splitCommand(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const readMcp = (): McpServerConfig[] => { try { const l = JSON.parse(kv.getItem(MCP_KEY) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };

const McpServers: React.FC = () => {
  const [list, setList] = useState<McpServerConfig[]>(readMcp);
  const [status, setStatus] = useState<McpStatus[]>([]);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<'program' | 'address'>('program');
  const [name, setName] = useState('');
  const [line, setLine] = useState('');
  const [token, setToken] = useState('');
  const refresh = useCallback(() => { rpc<McpStatus[]>('mcp_status').then(setStatus).catch(() => undefined); }, []);
  useEffect(() => { refresh(); return onCoreEvent((e) => { if (e.type === 'mcp') refresh(); }); }, [refresh]);
  const save = (l: McpServerConfig[]) => { setList(l); kv.setItem(MCP_KEY, JSON.stringify(l)); setTimeout(refresh, 300); };
  const add = () => {
    const id = `mcp-${Date.now().toString(36)}`;
    const cfg: McpServerConfig = kind === 'address'
      ? { id, name: name.trim(), url: line.trim(), headers: token.trim() ? { authorization: /^(bearer|basic) /i.test(token.trim()) ? token.trim() : `Bearer ${token.trim()}` } : undefined, enabled: true }
      : (() => { const [command, ...args] = splitCommand(line.trim()); return { id, name: name.trim(), command, args, enabled: true }; })();
    save([...list, cfg]);
    setAdding(false); setName(''); setLine(''); setToken('');
  };
  const stateText = (st?: McpStatus) => !st ? 'Not started' : st.state === 'ready' ? `${st.tools.length} tool${st.tools.length === 1 ? '' : 's'}` : st.state === 'starting' ? 'Starting…' : st.state === 'error' ? 'Not working' : 'Off';
  const valid = name.trim() && line.trim() && (kind === 'program' || /^https?:\/\//i.test(line.trim()));
  return (
    <Section title="Tool servers (MCP)" hint="Give chat and Work more tools by connecting MCP servers: a program Lotus starts on this PC, or a web address. Lotus asks before each use of their tools, as it does for anything that changes your files or sends something out.">
      {list.length > 0 && (
        <ul className="divide-y divide-[var(--sep)] rounded-[10px] border border-[var(--sep)]">
          {list.map((c) => {
            const st = status.find((x) => x.id === c.id);
            return (
              <li key={c.id} className="px-3 py-2 flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] truncate">{c.name}</p>
                  <p className="text-[12px] text-[var(--color-text-muted)] truncate font-mono">{c.url ?? [c.command, ...(c.args ?? [])].join(' ')}</p>
                  <p className={`text-[12px] ${st?.state === 'error' ? 'text-[var(--c-red)]' : 'text-[var(--color-text-muted)]'}`} title={st?.tools.join(', ')}>{c.enabled === false ? 'Off' : stateText(st)}{st?.error ? `: ${st.error}` : ''}</p>
                </div>
                <IconBtn label={`Restart ${c.name}`} onClick={() => { void rpc('mcp_restart', { id: c.id }).then(refresh); }}><RotateCw className="w-3.5 h-3.5" /></IconBtn>
                <Toggle checked={c.enabled !== false} onChange={(v) => save(list.map((x) => (x.id === c.id ? { ...x, enabled: v } : x)))} ariaLabel={`Use ${c.name}`} />
                <IconBtn label={`Remove ${c.name}`} onClick={() => { const { rest, index } = takeOut(list, c.id); save(rest); offerUndo(`${c.name} removed`, () => save(putBack(rest, c, index)), () => undefined); }}><Trash2 className="w-3.5 h-3.5" /></IconBtn>
              </li>
            );
          })}
        </ul>
      )}
      {adding ? (
        <div className="space-y-2 rounded-[10px] border border-[var(--sep)] p-3">
          <div className="flex gap-2">
            <div className="w-44 shrink-0"><Select aria-label="Server kind" value={kind} onChange={(e) => setKind(e.target.value as 'program' | 'address')}>
              <option value="program">Program on this PC</option>
              <option value="address">Web address</option>
            </Select></div>
            <div className="flex-1"><TextInput aria-label="Server name" placeholder="Name, e.g. GitHub" value={name} onChange={(e) => setName(e.target.value)} /></div>
          </div>
          <TextInput aria-label={kind === 'program' ? 'Command' : 'Address'} className="font-mono" value={line} onChange={(e) => setLine(e.target.value)}
            placeholder={kind === 'program' ? 'npx -y @modelcontextprotocol/server-filesystem C:\\Users\\me\\Documents' : 'https://example.com/mcp'} />
          {kind === 'address' && <TextInput type="password" aria-label="Access key" placeholder="Access key (optional)" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />}
          <div className="flex gap-2 justify-end">
            <Btn variant="ghost" onClick={() => setAdding(false)}>Cancel</Btn>
            <Btn variant="primary" disabled={!valid} onClick={add}>Add server</Btn>
          </div>
        </div>
      ) : (
        <Btn icon={<Plus className="w-3.5 h-3.5" />} onClick={() => setAdding(true)}>Add a tool server</Btn>
      )}
    </Section>
  );
};

export const AdvancedPanel: React.FC<P> = (p) => (
  <div>
    <McpServers />
    <p className="pt-3 text-[12px] text-[var(--color-text-muted)]">Cloud models with your own key and the local API for other apps are in Settings → Models.</p>
  </div>
);
