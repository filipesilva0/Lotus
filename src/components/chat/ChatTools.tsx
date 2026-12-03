// 0.25: the Chat page's extra tray tools: Style (personality and reply style for this chat), Export,
// and the sign that shows which rules files this chat follows. 0.28: Presets, and the cloud note.
// 0.29: Compare (several answers side by side, optionally combined into one) and the side-by-side chat.
import React, { useEffect, useRef, useState } from 'react';
import { Check, Cloud, Columns2, Download, FileCode2, GitCompareArrows, Layers, Palette, Plus, ScrollText, Square, SquareCheck } from 'lucide-react';
import type { ModelPreset } from '../../chat/presets';
import { PRESET_IDEAS } from '../../chat/presets';
import type { ThinkLevel } from '../../chat/thinkLevel';
import { prettyModelName } from '../../models/names';
import type { Personality, ReplyStyle } from '../../types/lotus';
import { REPLY_STYLES, replyStyleLabel } from '../../chat/replyStyle';
import { EXPORT_FORMATS, type ExportFormat } from '../../chat/exportChat';
import { Btn, TextArea, cx } from '../common/ui';
import { Modal } from '../common/Modal';
import { Toggle } from '../common/Toggle';
import { isEditableRule, NEW_RULES_TEMPLATE } from '../../chat/rulesFiles';

/** A tray button whose menu opens upwards, like the model menu. */
const TrayMenu: React.FC<{ icon: React.ReactNode; label: string; tip: string; width?: number; children: (close: () => void) => React.ReactNode; active?: boolean }> = ({ icon, label, tip, width = 300, children, active }) => {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" data-tip={open ? undefined : tip} data-tip-wrap=""
        className={cx('tip h-7 inline-flex items-center gap-1.5 px-2 rounded-[8px] text-[13px] hover:bg-[var(--hover)] hover:text-[var(--color-text-main)] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)] max-w-[240px]',
          active ? 'text-[var(--color-accent-vibrant)]' : 'text-[var(--color-text-muted)]', open && 'bg-[var(--hover)]')}>
        {icon}<span className="truncate">{label}</span>
      </button>
      {open && (
        <div role="menu" style={{ width }} className="material-frosted absolute bottom-full left-0 mb-2 max-h-[420px] overflow-y-auto p-1 rounded-[10px] z-30">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
};

const Item: React.FC<{ on?: boolean; onClick: () => void; title: string; hint?: string; icon?: React.ReactNode }> = ({ on, onClick, title, hint, icon }) => (
  <button type="button" role="menuitemradio" aria-checked={on} onClick={onClick}
    className={cx('w-full flex items-start gap-2 px-2.5 py-1.5 rounded-[6px] text-left text-[13px] focus:outline-none focus-visible:bg-[var(--hover)]', on ? 'bg-[var(--color-accent-pastel)]' : 'hover:bg-[var(--hover)]')}>
    <span className="w-4 shrink-0 mt-0.5">{icon ?? (on && <Check className="w-3.5 h-3.5 text-[var(--color-accent-vibrant)]" />)}</span>
    <span className="min-w-0"><span className="block">{title}</span>{hint && <span className="block text-[12px] text-[var(--color-text-muted)]">{hint}</span>}</span>
  </button>
);
const Heading: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="px-2.5 pt-1.5 pb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">{children}</p>;

/** Style: the personality and how replies are written, for this chat. */
export const StyleMenu: React.FC<{
  personalities: Personality[]; personalityId: string; onPersonality: (id: string) => void;
  style: ReplyStyle; styleIsDefault: boolean; onStyle: (s: ReplyStyle | undefined) => void; onManage: () => void;
}> = ({ personalities, personalityId, onPersonality, style, styleIsDefault, onStyle, onManage }) => {
  const p = personalities.find((x) => x.id === personalityId);
  const label = [p?.name, style !== 'normal' ? replyStyleLabel(style) : ''].filter(Boolean).join(' · ') || 'Style';
  return (
    <TrayMenu icon={<Palette className="w-4 h-4" />} label={label} active={!!p || style !== 'normal'} width={320}
      tip="Personality and reply style for this chat">
      {(close) => (<>
        <Heading>Reply style</Heading>
        {REPLY_STYLES.map((s) => <Item key={s.id} on={style === s.id} title={s.label + (styleIsDefault && style === s.id ? ' (default)' : '')} hint={s.hint} onClick={() => { onStyle(s.id); close(); }} />)}
        <div role="separator" className="my-1 mx-2 h-px bg-[var(--sep)]" />
        <Heading>Personality</Heading>
        <Item on={!p} title="Just the soul" hint="Who the assistant is in Assistant → Soul, nothing added" onClick={() => { onPersonality(''); close(); }} />
        {personalities.map((x) => <Item key={x.id} on={x.id === personalityId} title={x.name} hint={x.prompt.length > 70 ? `${x.prompt.slice(0, 70)}…` : x.prompt} onClick={() => { onPersonality(x.id); close(); }} />)}
        <div role="separator" className="my-1 mx-2 h-px bg-[var(--sep)]" />
        <button type="button" onClick={() => { close(); onManage(); }} className="w-full px-2.5 py-1.5 rounded-[6px] text-left text-[13px] hover:bg-[var(--hover)]">Make or change personalities…</button>
      </>)}
    </TrayMenu>
  );
};

/** Export: Markdown, Word, PDF or a copied page. */
export const ExportMenu: React.FC<{ onExport: (f: ExportFormat) => void; disabled?: boolean }> = ({ onExport, disabled }) => (
  disabled ? null : (
    <TrayMenu icon={<Download className="w-4 h-4" />} label="Export" tip="Save this chat as Markdown, Word or PDF, or copy it as a tidy page" width={300}>
      {(close) => (<>
        <Heading>Export this chat</Heading>
        {EXPORT_FORMATS.map((f) => <Item key={f.id} title={f.label} hint={f.hint} icon={<FileCode2 className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />} onClick={() => { close(); onExport(f.id); }} />)}
      </>)}
    </TrayMenu>
  )
);

/** The rules files this chat follows; opens the rules editor. */
export const RulesChip: React.FC<{ sign: string; onOpen: () => void }> = ({ sign, onOpen }) => (
  <button type="button" onClick={onOpen} data-tip="This chat follows these rules files from its folder. Click to read or edit them." data-tip-wrap=""
    className="tip h-7 inline-flex items-center gap-1.5 px-2 rounded-[8px] text-[13px] text-[var(--color-accent-vibrant)] hover:bg-[var(--hover)] max-w-[200px]">
    <ScrollText className="w-4 h-4 shrink-0" /><span className="truncate">{sign}</span>
  </button>
);

/** 0.25: read and edit a chat folder's rules files, or start an AGENTS.md. Saving writes the file in the folder. */
export const RulesEditor: React.FC<{
  open: boolean; onClose: () => void; folder: string;
  files: { rel: string; kind: 'soul' | 'rules' | 'memory'; content: string }[]; off: string[];
  onToggle: (rel: string) => void; onSave: (rel: string, content: string) => Promise<void>;
}> = ({ open, onClose, folder, files, off, onToggle, onSave }) => {
  const rules = files.filter((f) => f.kind === 'rules');
  const [rel, setRel] = useState<string>('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null);
  const current = rules.find((f) => f.rel === rel);
  const pick = (r: string) => { setRel(r); setDraft(rules.find((f) => f.rel === r)?.content ?? NEW_RULES_TEMPLATE); setMsg(null); };
  useEffect(() => { if (open) pick(rules[0]?.rel ?? 'AGENTS.md'); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const editable = isEditableRule(rel);
  const dirty = draft !== (current?.content ?? '');
  const save = async () => {
    setBusy(true); setMsg(null);
    try { await onSave(rel, draft); setMsg({ tone: 'ok', text: current ? `Saved ${rel}.` : `Created ${rel}. Lotus follows it from your next message.` }); }
    catch (e) { setMsg({ tone: 'error', text: (e as Error).message }); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Rules for this folder" wide
      footer={<>
        {msg && <span role={msg.tone === 'error' ? 'alert' : 'status'} className={cx('mr-auto self-center text-[12px]', msg.tone === 'error' ? 'text-[var(--c-red)]' : 'text-[var(--c-green)]')}>{msg.text}</span>}
        <Btn variant="ghost" onClick={onClose}>Close</Btn>
        <Btn variant="primary" disabled={!editable || !dirty || busy} loading={busy} onClick={() => void save()}>{current ? 'Save' : 'Create File'}</Btn>
      </>}>
      <p className="text-[12px] text-[var(--color-text-muted)] mb-3 leading-snug">Rules files in <span className="font-medium text-[var(--color-text-main)]">{folder}</span> are read before every reply in chats that use this folder. Switch one off to ignore it in this chat only.</p>
      <div className="flex flex-wrap gap-1.5 mb-3" role="tablist" aria-label="Rules files">
        {rules.map((f) => (
          <span key={f.rel} className={cx('inline-flex items-center gap-1 h-7 pl-2.5 pr-1 rounded-[8px] text-[12px]', f.rel === rel ? 'bg-[var(--color-accent-pastel)] text-[var(--color-accent-vibrant)]' : 'bg-[var(--hover)]')}>
            <button type="button" role="tab" aria-selected={f.rel === rel} onClick={() => pick(f.rel)} className={cx(off.includes(f.rel) && 'line-through opacity-60')}>{f.rel}</button>
            <Toggle checked={!off.includes(f.rel)} onChange={() => onToggle(f.rel)} ariaLabel={`Use ${f.rel} in this chat`} size="sm" />
          </span>
        ))}
        {!rules.some((f) => f.rel === 'AGENTS.md') && (
          <button type="button" role="tab" aria-selected={rel === 'AGENTS.md' && !current} onClick={() => pick('AGENTS.md')}
            className={cx('h-7 px-2.5 rounded-[8px] text-[12px] border border-dashed border-[var(--sep)]', rel === 'AGENTS.md' && !current && 'bg-[var(--color-accent-pastel)]')}>+ New AGENTS.md</button>
        )}
      </div>
      {!editable && <p className="mb-2 text-[12px] text-[var(--color-text-muted)]">Lotus reads this file but doesn't edit it here. Open it in your editor to change it.</p>}
      <TextArea value={draft} onChange={(e) => setDraft(e.target.value)} readOnly={!editable} rows={14} aria-label={`Contents of ${rel}`} className="font-mono !text-[12px]" />
    </Modal>
  );
};

/**
 * 0.28: presets. Pick one to switch model, settings and personality together; save what is chosen now
 * as a new one. Cloud presets carry a cloud mark, since their messages leave this PC.
 */
export const PresetMenu: React.FC<{
  presets: ModelPreset[]; activeId: string; where: (p: ModelPreset) => string;
  onPick: (p: ModelPreset) => void; onSave: (name: string, idea?: { temperature: number; thinkLevel: ThinkLevel }) => void; onManage: () => void;
}> = ({ presets, activeId, where, onPick, onSave, onManage }) => {
  const [name, setName] = useState('');
  const active = presets.find((p) => p.id === activeId);
  const unused = PRESET_IDEAS.filter((i) => !presets.some((p) => p.name.toLowerCase() === i.name.toLowerCase()));
  return (
    <TrayMenu icon={<Layers className="w-4 h-4" />} label={active?.name ?? 'Preset'} active={!!active} width={320}
      tip="Presets: a model with its settings and personality under one name">
      {(close) => (<>
        <Heading>Presets</Heading>
        {!presets.length && <p className="px-2.5 pb-1.5 text-[12px] text-[var(--color-text-muted)] leading-snug">None yet. Save what is chosen now (model, thinking, temperature, memory size and personality) under a name.</p>}
        {presets.map((p) => <Item key={p.id} on={p.id === activeId} title={p.name} hint={`${prettyModelName(p.model) || 'No model'} · ${where(p)}`}
          icon={p.id === activeId ? undefined : where(p).startsWith('Cloud') ? <Cloud className="w-3.5 h-3.5 text-[var(--c-orange)]" aria-label="Cloud" /> : undefined}
          onClick={() => { onPick(p); close(); }} />)}
        <div role="separator" className="my-1 mx-2 h-px bg-[var(--sep)]" />
        <Heading>Save as a preset</Heading>
        <form className="px-2.5 pb-1.5 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSave(name); setName(''); close(); } }}>
          <input value={name} onChange={(e) => setName(e.target.value)} aria-label="Preset name" placeholder="Name, e.g. Fast coder" maxLength={40}
            className="flex-1 min-w-0 h-7 px-2 rounded-[6px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] text-[13px] focus:outline-none focus-visible:shadow-[0_0_0_2px_var(--ring)]" />
          <Btn size="sm" variant="primary" type="submit" disabled={!name.trim()}>Save</Btn>
        </form>
        {unused.length > 0 && <p className="px-2.5 pb-1 text-[12px] text-[var(--color-text-muted)]">Or start from an idea, with the model chosen now:</p>}
        {unused.slice(0, 3).map((i) => <Item key={i.name} title={i.name} hint={i.hint} icon={<Plus className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />} onClick={() => { onSave(i.name, { temperature: i.temperature, thinkLevel: i.thinkLevel }); close(); }} />)}
        <div role="separator" className="my-1 mx-2 h-px bg-[var(--sep)]" />
        <button type="button" onClick={() => { close(); onManage(); }} className="w-full px-2.5 py-1.5 rounded-[6px] text-left text-[13px] hover:bg-[var(--hover)]">Rename or delete presets…</button>
      </>)}
    </TrayMenu>
  );
};

/** 0.28: says plainly, above the message box, that messages go to a cloud service. */
export const LeavesPcNote: React.FC<{ service: string; onLocal: () => void }> = ({ service, onLocal }) => (
  <p role="note" className="mb-2 px-1 flex items-center gap-1.5 text-[12px] text-[var(--c-orange)]">
    <Cloud className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
    <span className="text-[var(--color-text-main)]">Messages in this chat go to <span className="font-medium">{service}</span>, outside this PC.</span>
    <button type="button" className="font-medium text-[var(--color-accent-vibrant)] hover:underline" onClick={onLocal}>Use this PC instead</button>
  </p>
);

/** 0.29: one thing that can answer in Compare (what is chosen now, a preset, or a model). */
export interface CompareOption { pick: string; label: string; hint: string; cloud?: boolean }

/**
 * 0.29 Compare: switch it on for this chat, pick two or three answerers, and choose whether one model
 * combines their answers into one reply. Also starts a side-by-side chat with the first two.
 */
export const CompareMenu: React.FC<{
  on: boolean; onToggle: (on: boolean) => void;
  options: CompareOption[]; picks: string[]; onPicks: (p: string[]) => void;
  combine: boolean; onCombine: (v: boolean) => void; combiner: string; onCombiner: (p: string) => void;
  blind: boolean; onBlind: (v: boolean) => void;
  how: string; onSplit: () => void; max: number;
}> = ({ on, onToggle, options, picks, onPicks, combine, onCombine, combiner, onCombiner, blind, onBlind, how, onSplit, max }) => {
  const chosen = picks.filter((p) => options.some((o) => o.pick === p));
  const toggle = (p: string) => onPicks(chosen.includes(p) ? chosen.filter((x) => x !== p) : chosen.length >= max ? chosen : [...chosen, p]);
  return (
    <TrayMenu icon={<GitCompareArrows className="w-4 h-4" />} label={on ? `Compare · ${chosen.length}${blind ? ' · blind' : ''}` : 'Compare'} active={on} width={340}
      tip="Ask once and see answers from two or three models side by side, then keep the best or combine them">
      {(close) => (<>
        <div className="flex items-center gap-2 px-2.5 py-1.5">
          <span className="flex-1 text-[13px] font-medium">Compare answers in this chat</span>
          <Toggle checked={on} onChange={(v) => onToggle(v)} ariaLabel="Compare answers in this chat" size="sm" disabled={!on && chosen.length < 2} />
        </div>
        <p className="px-2.5 pb-1 text-[12px] text-[var(--color-text-muted)] leading-snug">
          {chosen.length < 2 ? `Pick two or three to compare (${chosen.length} picked).` : `${chosen.length} answer every message. Keep the best one; the others stay as its other versions.`}
        </p>
        <Heading>Who answers (up to {max})</Heading>
        {options.map((o) => {
          const sel = chosen.includes(o.pick);
          return (
            <button key={o.pick} type="button" role="menuitemcheckbox" aria-checked={sel} onClick={() => toggle(o.pick)} disabled={!sel && chosen.length >= max}
              className={cx('w-full flex items-start gap-2 px-2.5 py-1.5 rounded-[6px] text-left text-[13px] disabled:opacity-50 focus:outline-none focus-visible:bg-[var(--hover)]', sel ? 'bg-[var(--color-accent-pastel)]' : 'hover:bg-[var(--hover)]')}>
              <span className="w-4 shrink-0 mt-0.5">{sel ? <SquareCheck className="w-3.5 h-3.5 text-[var(--color-accent-vibrant)]" /> : <Square className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />}</span>
              <span className="min-w-0 flex-1"><span className="block truncate">{o.label}</span><span className="block text-[12px] text-[var(--color-text-muted)] truncate">{o.hint}</span></span>
              {o.cloud && <Cloud className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--c-orange)]" aria-label="Cloud: leaves this PC" />}
            </button>
          );
        })}
        {options.length < 2 && <p className="px-2.5 pb-1.5 text-[12px] text-[var(--color-text-muted)] leading-snug">You need two models or presets. Save a preset next to the message box, or get another model in Models.</p>}
        <div role="separator" className="my-1 mx-2 h-px bg-[var(--sep)]" />
        {/* 0.41: the blind test from Models' Arena lives here now, with the rest of comparing. */}
        <div className="flex items-center gap-2 px-2.5 py-1.5">
          <span className="flex-1 min-w-0"><span className="block text-[13px]">Blind test</span><span className="block text-[12px] text-[var(--color-text-muted)] leading-snug">Hide which model wrote which answer until you keep one. Your picks build a scoreboard in Models.</span></span>
          <Toggle checked={blind} onChange={onBlind} ariaLabel="Blind test: hide the model names until you keep one" size="sm" />
        </div>
        <div className="flex items-center gap-2 px-2.5 py-1.5">
          <span className="flex-1 min-w-0"><span className="block text-[13px]">Combine into one reply</span><span className="block text-[12px] text-[var(--color-text-muted)] leading-snug">One model reads every answer and writes one reply from the best parts.</span></span>
          <Toggle checked={combine} onChange={onCombine} ariaLabel="Combine the answers into one reply" size="sm" />
        </div>
        {combine && (
          <label className="flex items-center gap-2 px-2.5 pb-1.5 text-[12px] text-[var(--color-text-muted)]">
            Combined by
            <select value={options.some((o) => o.pick === combiner) ? combiner : 'current'} onChange={(e) => onCombiner(e.target.value)}
              className="flex-1 min-w-0 h-7 px-1.5 rounded-[6px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] text-[13px] text-[var(--color-text-main)] focus:outline-none focus-visible:shadow-[0_0_0_2px_var(--ring)]">
              {options.map((o) => <option key={o.pick} value={o.pick}>{o.label}</option>)}
            </select>
          </label>
        )}
        {chosen.length >= 2 && <p className="px-2.5 py-1 text-[12px] text-[var(--color-text-muted)] leading-snug">{how}</p>}
        <p className="px-2.5 pb-1 text-[12px] text-[var(--color-text-muted)] leading-snug">Compared answers don’t use tools, web search or memory, so each model answers from your words alone.</p>
        <div role="separator" className="my-1 mx-2 h-px bg-[var(--sep)]" />
        <Item title="Two chats side by side" hint={chosen.length >= 2 ? 'A new chat in two columns with the first two picked, each keeping its own conversation' : 'Pick two above first'}
          icon={<Columns2 className="w-3.5 h-3.5 text-[var(--color-text-muted)]" />} onClick={() => { if (chosen.length >= 2) { close(); onSplit(); } }} />
      </>)}
    </TrayMenu>
  );
};
