// 0.33: Assistant → Memory → Map. What Lotus knows, as dots joined by the topics they share. Click a
// memory to read why Lotus kept it, change it or forget it; click a topic to light up everything about it.

import React, { useMemo, useState } from 'react';
import { Check, Trash2, X } from 'lucide-react';
import { buildMemoryGraph, neighbours } from '../../memory/graph';
import { TIER_LABEL, tierOf } from '../../memory/layers';
import type { MemoryItem, MemoryTier } from '../../types/lotus';
import { Btn, IconBtn, TextArea } from '../common/ui';

const TIER_COLOUR: Record<MemoryTier, string> = { long: 'var(--c-blue)', short: 'var(--c-orange)', chat: 'var(--c-purple)' };

export const MemoryMap: React.FC<{
  memories: MemoryItem[]; chatTitle: (id: string) => string | undefined;
  onSave: (m: MemoryItem, text: string) => void; onForget: (m: MemoryItem) => void;
}> = ({ memories, chatTitle, onSave, onForget }) => {
  const W = 820, H = 520;
  const g = useMemo(() => buildMemoryGraph(memories, { width: W, height: H }), [memories]);
  const [hover, setHover] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const focus = hover ?? picked;
  const lit = useMemo(() => (focus ? neighbours(g, focus) : null), [g, focus]);
  const pos = useMemo(() => new Map(g.nodes.map((n) => [n.id, n])), [g]);
  const item = picked && !picked.startsWith('t:') ? memories.find((m) => m.id === picked) : undefined;
  const topic = picked?.startsWith('t:') ? picked.slice(2) : null;
  const about = topic ? memories.filter((m) => lit?.has(m.id)) : [];

  if (!memories.length) return <p className="px-3 py-10 text-[13px] text-center text-[var(--color-text-muted)]">Nothing remembered yet, so there is nothing to map.</p>;

  const pick = (id: string) => {
    setPicked(id === picked ? null : id);
    const m = memories.find((x) => x.id === id);
    setDraft(m?.text ?? '');
  };

  return (
    <div className="mt-3 relative rounded-[12px] bg-[var(--color-bg-card)] shadow-[inset_0_0_0_0.5px_var(--sep)] overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 px-3 pt-2.5 text-[12px] text-[var(--color-text-muted)]">
        {(['long', 'short', 'chat'] as MemoryTier[]).map((t) => <span key={t} className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: TIER_COLOUR[t] }} />{t === 'chat' ? 'Chat notes' : TIER_LABEL[t]}</span>)}
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full border border-[var(--color-text-muted)]" />Topic</span>
        <span className="ml-auto">{g.topics.length ? `${g.topics.length} topics joining ${memories.length} memories` : 'No shared topics yet'}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block select-none" role="img" aria-label={`Memory map: ${memories.length} memories and ${g.topics.length} topics`}>
        {g.edges.map((e) => {
          const a = pos.get(e.from)!, b = pos.get(e.to)!;
          const on = !lit || (lit.has(e.from) && lit.has(e.to));
          return <line key={`${e.from}>${e.to}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--color-text-muted)" strokeOpacity={on ? 0.35 : 0.06} strokeWidth={1} />;
        })}
        {g.nodes.map((n) => {
          const on = !lit || lit.has(n.id);
          const sel = picked === n.id;
          return (
            <g key={n.id} transform={`translate(${n.x},${n.y})`} opacity={on ? 1 : 0.25} className="cursor-pointer"
              onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onClick={() => pick(n.id)}
              tabIndex={0} role="button" aria-label={n.kind === 'topic' ? `Topic ${n.label}` : n.label} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(n.id); } }}>
              {n.kind === 'topic'
                ? <><circle r={n.r} fill="var(--color-bg-card)" stroke="var(--color-text-muted)" strokeWidth={sel ? 2.5 : 1.2} />
                  <text y={-n.r - 4} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--color-text)">{n.label}</text></>
                : <><circle r={n.r} fill={TIER_COLOUR[n.tier ?? 'long']} stroke={sel ? 'var(--color-text)' : 'none'} strokeWidth={2} />
                  {(hover === n.id || sel) && <text y={n.r + 14} textAnchor="middle" fontSize={11} fill="var(--color-text)">{n.label.length > 46 ? `${n.label.slice(0, 44)}…` : n.label}</text>}</>}
            </g>
          );
        })}
      </svg>

      {item && (
        <div className="absolute right-3 top-10 w-[300px] max-w-[calc(100%-24px)] rounded-[12px] bg-[var(--color-bg-elevated,var(--color-bg-card))] shadow-[0_8px_28px_rgba(0,0,0,0.18),0_0_0_0.5px_var(--sep)] p-3">
          <div className="flex items-center gap-2 mb-1.5">
            <span className="w-2.5 h-2.5 rounded-full" style={{ background: TIER_COLOUR[tierOf(item)] }} />
            <span className="text-[12px] font-semibold flex-1">{tierOf(item) === 'chat' ? 'Chat note' : TIER_LABEL[tierOf(item)]}{item.kind === 'instruction' ? ' · Rule' : ''}</span>
            <IconBtn label="Close" className="!w-6 !h-6" onClick={() => setPicked(null)}><X className="w-3.5 h-3.5" /></IconBtn>
          </div>
          <TextArea aria-label="Memory text" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} className="!text-[13px]" />
          {(item.why || item.fromChat) && (
            <p className="mt-1.5 text-[12px] leading-snug text-[var(--color-text-muted)]">
              {item.why && <>Why: {item.why}. </>}
              {item.fromChat && <>From the chat “{chatTitle(item.fromChat) ?? 'a deleted chat'}”.</>}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <Btn size="sm" variant="primary" icon={<Check className="w-3.5 h-3.5" />} disabled={!draft.trim() || draft.trim() === item.text} onClick={() => onSave(item, draft.trim())}>Save</Btn>
            <Btn size="sm" variant="secondary" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => { onForget(item); setPicked(null); }}>Forget</Btn>
          </div>
        </div>
      )}
      {topic && (
        <div className="absolute right-3 top-10 w-[300px] max-w-[calc(100%-24px)] max-h-[440px] overflow-y-auto rounded-[12px] bg-[var(--color-bg-elevated,var(--color-bg-card))] shadow-[0_8px_28px_rgba(0,0,0,0.18),0_0_0_0.5px_var(--sep)] p-3">
          <div className="flex items-center gap-2 mb-1.5"><span className="text-[13px] font-semibold flex-1">About “{topic}”</span><IconBtn label="Close" className="!w-6 !h-6" onClick={() => setPicked(null)}><X className="w-3.5 h-3.5" /></IconBtn></div>
          <ul className="space-y-1.5">{about.map((m) => <li key={m.id}><button type="button" className="text-left text-[13px] leading-snug hover:underline" onClick={() => pick(m.id)}>{m.text}</button></li>)}</ul>
        </div>
      )}
    </div>
  );
};
