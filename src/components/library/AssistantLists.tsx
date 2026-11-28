// 0.25: Assistant → Personalities and Assistant → Commands. Both are simple lists: ready-made entries
// you can change (and reset), and your own you can add and delete. Saved in Settings.
import React, { useEffect, useState } from 'react';
import { Bookmark, Plus, RotateCcw, Smile, Trash2 } from 'lucide-react';
import type { CommandTemplate, LotusSettings, Personality } from '../../types/lotus';
import { BUILTIN_PERSONALITIES, allPersonalities } from '../../chat/personalities';
import { BUILTIN_TEMPLATES, allTemplates, cleanTemplateName, templateNameProblem } from '../../chat/templates';
import { SLASH } from '../chat/Composer';
import { REPLY_STYLES } from '../../chat/replyStyle';
import { Btn, TextArea, TextInput, cx } from '../common/ui';
import { PaneBar } from '../common/Pane';
import { uid } from '../../lib/persist';

type Entry = { id: string; title: string; sub: string; builtin?: boolean; changed?: boolean };

/** Two columns: the list, and the editor for the one picked. */
const ListEditor: React.FC<{
  heading: string; intro: string; icon: React.ReactNode; entries: Entry[]; addLabel: string; onAdd: () => string;
  selected: string; onSelect: (id: string) => void; editor: React.ReactNode; footer?: React.ReactNode;
}> = ({ heading, intro, icon, entries, addLabel, onAdd, selected, onSelect, editor, footer }) => (
  <div className="flex-1 min-h-0 flex flex-col">
    <PaneBar><h2 className="text-[13px] font-semibold flex-1">{heading}</h2><Btn size="sm" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => onSelect(onAdd())}>{addLabel}</Btn></PaneBar>
    <div className="flex-1 min-h-0 flex">
      <div className="w-[280px] shrink-0 border-r border-[var(--sep)] overflow-y-auto p-2 space-y-0.5">
        <p className="px-2 pb-2 text-[12px] text-[var(--color-text-muted)] leading-snug">{intro}</p>
        {entries.map((e) => (
          <button key={e.id} type="button" onClick={() => onSelect(e.id)} aria-current={e.id === selected ? 'true' : undefined}
            className={cx('w-full flex items-start gap-2 px-2.5 py-1.5 rounded-[8px] text-left', e.id === selected ? 'bg-[var(--pressed)]' : 'hover:bg-[var(--hover)]')}>
            <span className="mt-0.5 text-[var(--color-text-muted)]">{icon}</span>
            <span className="min-w-0">
              <span className="block text-[13px] font-medium truncate">{e.title}</span>
              <span className="block text-[12px] text-[var(--color-text-muted)] truncate">{e.builtin ? (e.changed ? 'Ready-made, changed' : 'Ready-made') : 'Yours'} · {e.sub}</span>
            </span>
          </button>
        ))}
        {footer}
      </div>
      <div className="flex-1 min-w-0 overflow-y-auto p-5">{editor}</div>
    </div>
  </div>
);

const Label: React.FC<{ children: React.ReactNode; htmlFor: string }> = ({ children, htmlFor }) => <label htmlFor={htmlFor} className="block mb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">{children}</label>;

export const PersonalitiesPane: React.FC<{ settings: LotusSettings; onSettings: (p: Partial<LotusSettings>) => void }> = ({ settings, onSettings }) => {
  const own = settings.personalities ?? [];
  const list = allPersonalities(own);
  const [sel, setSel] = useState(list[0]?.id ?? '');
  const cur = list.find((p) => p.id === sel) ?? list[0];
  const [name, setName] = useState(''); const [prompt, setPrompt] = useState('');
  useEffect(() => { setName(cur?.name ?? ''); setPrompt(cur?.prompt ?? ''); }, [cur?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const base = BUILTIN_PERSONALITIES.find((b) => b.id === cur?.id);
  const save = () => {
    if (!cur || !name.trim() || !prompt.trim()) return;
    const next: Personality = { id: cur.id, name: name.trim().slice(0, 40), prompt: prompt.trim(), builtin: !!base };
    onSettings({ personalities: own.some((p) => p.id === cur.id) ? own.map((p) => (p.id === cur.id ? next : p)) : [...own, next] });
  };
  const dirty = !!cur && (name !== cur.name || prompt !== cur.prompt);
  const add = () => { const p: Personality = { id: uid('pers'), name: 'New personality', prompt: 'Describe how it should talk and behave.' }; onSettings({ personalities: [...own, p] }); return p.id; };
  return (
    <ListEditor heading="Personalities" icon={<Smile className="w-3.5 h-3.5" />} addLabel="New Personality" onAdd={add} selected={cur?.id ?? ''} onSelect={setSel}
      intro="A personality changes how the assistant behaves in one chat. Pick it with Style under the chat box. Its name and soul stay the same."
      entries={list.map((p) => ({ id: p.id, title: p.name, sub: p.prompt, builtin: !!BUILTIN_PERSONALITIES.find((b) => b.id === p.id), changed: own.some((o) => o.id === p.id) }))}
      editor={cur && (
        <div className="max-w-[560px] space-y-4">
          <div><Label htmlFor="pers-name">Name</Label><TextInput id="pers-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></div>
          <div><Label htmlFor="pers-prompt">How it behaves</Label><TextArea id="pers-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={7} />
            <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Write it as instructions, like “Be blunt and skip compliments.”</p></div>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={settings.defaultPersonality === cur.id} onChange={(e) => onSettings({ defaultPersonality: e.target.checked ? cur.id : '' })} />
            Use for new chats
          </label>
          <div className="flex gap-2">
            <Btn variant="primary" disabled={!dirty || !name.trim() || !prompt.trim()} onClick={save}>Save</Btn>
            {base && own.some((p) => p.id === cur.id) && <Btn icon={<RotateCcw className="w-3.5 h-3.5" />} onClick={() => onSettings({ personalities: own.filter((p) => p.id !== cur.id) })}>Reset to Ready-made</Btn>}
            {!base && <Btn variant="ghost" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => { onSettings({ personalities: own.filter((p) => p.id !== cur.id), ...(settings.defaultPersonality === cur.id ? { defaultPersonality: '' } : {}) }); setSel(list[0]?.id ?? ''); }}>Delete</Btn>}
          </div>
          <div className="pt-4 border-t border-[var(--sep)]">
            <Label htmlFor="reply-style">Default reply style</Label>
            <select id="reply-style" value={settings.replyStyle ?? 'normal'} onChange={(e) => onSettings({ replyStyle: e.target.value as LotusSettings['replyStyle'] })}
              className="h-8 px-2 rounded-[6px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] text-[13px]">
              {REPLY_STYLES.map((r) => <option key={r.id} value={r.id}>{r.label}: {r.hint}</option>)}
            </select>
            <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Every chat uses this unless you pick another style for it.</p>
          </div>
        </div>
      )} />
  );
};

export const CommandsPane: React.FC<{ settings: LotusSettings; onSettings: (p: Partial<LotusSettings>) => void }> = ({ settings, onSettings }) => {
  const own = settings.commandTemplates ?? [];
  const list = allTemplates(own);
  const [sel, setSel] = useState(list[0]?.id ?? '');
  const cur = list.find((t) => t.id === sel) ?? list[0];
  const [name, setName] = useState(''); const [help, setHelp] = useState(''); const [prompt, setPrompt] = useState('');
  useEffect(() => { setName(cur?.name ?? ''); setHelp(cur?.help ?? ''); setPrompt(cur?.prompt ?? ''); }, [cur?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const base = BUILTIN_TEMPLATES.find((b) => b.id === cur?.id);
  const clean = cleanTemplateName(name);
  const problem = cur ? templateNameProblem(clean, [...SLASH.map((c) => c.name), ...list.filter((t) => t.id !== cur.id).map((t) => t.name)]) : null;
  const dirty = !!cur && (clean !== cur.name || help !== cur.help || prompt !== cur.prompt);
  const save = () => {
    if (!cur || problem || !prompt.trim()) return;
    const next: CommandTemplate = { id: cur.id, name: clean, help: help.trim() || prompt.trim().slice(0, 50), prompt: prompt.trim(), builtin: !!base };
    onSettings({ commandTemplates: own.some((t) => t.id === cur.id) ? own.map((t) => (t.id === cur.id ? next : t)) : [...own, next] });
  };
  const add = () => {
    let n = 'my-command', k = 2;
    while (list.some((t) => t.name === n)) n = `my-command-${k++}`;
    const t: CommandTemplate = { id: uid('tpl'), name: n, help: 'What it does', prompt: 'Rewrite this as a polite email:\n\n{input}' };
    onSettings({ commandTemplates: [...own, t] }); return t.id;
  };
  return (
    <ListEditor heading="Commands" icon={<Bookmark className="w-3.5 h-3.5" />} addLabel="New Command" onAdd={add} selected={cur?.id ?? ''} onSelect={setSel}
      intro="Prompts you use often. Type / and the name in any chat, then your text: /summarise followed by an article sends the summary prompt with it. In a chat, /save name keeps your last message as a command."
      entries={list.map((t) => ({ id: t.id, title: `/${t.name}`, sub: t.help, builtin: !!BUILTIN_TEMPLATES.find((b) => b.id === t.id), changed: own.some((o) => o.id === t.id) }))}
      editor={cur && (
        <div className="max-w-[560px] space-y-4">
          <div><Label htmlFor="tpl-name">Name (what you type after /)</Label><TextInput id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={30} />
            {problem ? <p role="alert" className="mt-1 text-[12px] text-[var(--c-red)]">{problem}</p> : clean !== name.trim() && <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Saved as /{clean}</p>}</div>
          <div><Label htmlFor="tpl-help">Short description</Label><TextInput id="tpl-help" value={help} onChange={(e) => setHelp(e.target.value)} maxLength={60} /></div>
          <div><Label htmlFor="tpl-prompt">Prompt</Label><TextArea id="tpl-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={8} />
            <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Write {'{input}'} where the text you type after the command should go. Without it, your text goes at the end.</p></div>
          <div className="flex gap-2">
            <Btn variant="primary" disabled={!dirty || !!problem || !prompt.trim()} onClick={save}>Save</Btn>
            {base && own.some((t) => t.id === cur.id) && <Btn icon={<RotateCcw className="w-3.5 h-3.5" />} onClick={() => onSettings({ commandTemplates: own.filter((t) => t.id !== cur.id) })}>Reset to Ready-made</Btn>}
            {!base && <Btn variant="ghost" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => { onSettings({ commandTemplates: own.filter((t) => t.id !== cur.id) }); setSel(list[0]?.id ?? ''); }}>Delete</Btn>}
          </div>
        </div>
      )} />
  );
};
