// Voice studio 2 parts (0.32): how a voice delivers its words (mood, energy, tags), "say it in" another
// language, a voice designed from a description, personalities, and one list of every voice engine.

import React, { useMemo, useState } from 'react';
import { Check, Download, Drama, Languages, Sparkles, Volume2, Wand2 } from 'lucide-react';
import { MenuItem, Popover, SliderField } from '../../common/Pane';
import { ModeButton } from '../../common/PromptBox';
import { Banner, Btn, Select, TextArea, TextInput, cx } from '../../common/ui';
import { ClipAudio } from './parts';
import { deleteMedia } from '../../../lib/core';
import { installModel, useBuiltins } from '../../../lib/builtins';
import { LIBRARY } from '../../../models/library';
import { TRANSLATE_LANGS, withEffects, type VoiceOption } from '../../../voice/studio';
import {
  DELIVERY_TAGS, DESIGN_EXAMPLES, MOODS, NEUTRAL, PERSONALITIES, VOICE_ENGINES, designVoice, engineFit, engineOf, isNeutral,
  type Delivery, type Mood, type VoiceDesign,
} from '../../../voice/studio2';
import { Studio, speakWith } from '../../../voice/useStudio';

const moodLabel = (d?: Partial<Delivery> | null) => (isNeutral(d) ? 'Delivery' : `${MOODS.find((m) => m.id === d?.mood)?.label ?? 'Natural'}${d?.energy ? (d.energy > 0 ? ' · lively' : ' · low-key') : ''}`);

/** Mood, how much of it, energy, and the tags you can type. */
export const DeliveryPanel: React.FC<{ value: Partial<Delivery> | null | undefined; onChange: (d: Delivery) => void; compact?: boolean }> = ({ value, onChange, compact }) => {
  const d: Delivery = { ...NEUTRAL, ...(value ?? {}) } as Delivery;
  const set = (p: Partial<Delivery>) => onChange({ ...d, ...p });
  return (
    <div>
      <div className="flex flex-wrap gap-1.5 mb-3" role="radiogroup" aria-label="Mood">
        {MOODS.map((m) => (
          <button key={m.id} type="button" role="radio" aria-checked={d.mood === m.id} title={m.hint} onClick={() => set({ mood: m.id as Mood })}
            className={cx('h-7 px-2.5 rounded-full text-[12px] inline-flex items-center gap-1', d.mood === m.id ? 'is-selected font-medium' : 'bg-[var(--hover)] hover:bg-[var(--pressed)]')}>{d.mood === m.id && <Check className="w-3 h-3" aria-hidden="true" />}{m.label}</button>
        ))}
      </div>
      {d.mood !== 'neutral' && <SliderField label="How much" value={d.amount ?? 0.6} min={0.1} max={1} step={0.05} onChange={(v) => set({ amount: v })} format={(v) => `${Math.round(v * 100)}%`} />}
      <SliderField label="Energy" value={d.energy ?? 0} min={-1} max={1} step={0.1} onChange={(v) => set({ energy: v })} format={(v) => (v === 0 ? 'Normal' : v > 0 ? `Lively +${Math.round(v * 100)}` : `Low-key ${Math.round(v * 100)}`)} />
      {!compact && (
        <details className="group mt-1">
          <summary className="cursor-default text-[12px] font-semibold text-[var(--color-text-muted)] list-none">Tags you can type in the text</summary>
          <ul className="mt-1.5 space-y-0.5 text-[12px] text-[var(--color-text-muted)]">
            {DELIVERY_TAGS.map((t) => <li key={t.tag}><code className="text-[var(--color-text-main)]">{t.tag}</code> {t.does}</li>)}
          </ul>
          <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)] leading-snug">Lotus changes the voice’s pace, pitch and tone for each part. It works with every voice; the voice engines don’t act on their own, so the change is gentle.</p>
        </details>
      )}
    </div>
  );
};

/** The chat-bar chip for delivery: moods at a click, the rest in the panel. */
export const DeliveryButton: React.FC<{ value: Partial<Delivery> | null | undefined; onChange: (d: Delivery) => void }> = ({ value, onChange }) => (
  <Popover up className="w-[320px] p-2" trigger={(o, t) => <ModeButton on={!isNeutral(value) || o} onClick={t} icon={<Drama className="w-4 h-4" />} label={moodLabel(value)} title="How the voice says it: mood and energy. Tags like [pause] or [whisper] work in the text too." />}>
    {() => <div className="p-1"><DeliveryPanel value={value} onChange={onChange} /></div>}
  </Popover>
);

/** "Say it in": the chat model translates first, then the voice speaks the translation. */
export const SayInButton: React.FC<{ value: string; onChange: (lang: string) => void; voice: VoiceOption | null; canSpeak: (lang: string) => boolean }> = ({ value, onChange, canSpeak }) => (
  <Popover up className="w-[260px] max-h-[360px] overflow-y-auto" trigger={(o, t) => <ModeButton on={!!value || o} onClick={t} icon={<Languages className="w-4 h-4" />} label={value ? `In ${value}` : 'As Written'} title="Translate before speaking, so one voice can speak another language" />}>
    {(close) => (<>
      <p className="px-2.5 pt-1 pb-1.5 text-[12px] text-[var(--color-text-muted)] leading-snug">The chat model translates your text, then this voice says it. Languages the voice can’t pronounce well are marked.</p>
      <MenuItem active={!value} onClick={() => { onChange(''); close(); }}>As Written</MenuItem>
      {TRANSLATE_LANGS.map((l) => <MenuItem key={l} active={value === l} onClick={() => { onChange(l); close(); }}><span className="flex-1">{l}</span>{!canSpeak(l) && <span className="text-[12px] opacity-70">accent</span>}</MenuItem>)}
    </>)}
  </Popover>
);

/** "Warm older man, slow, British" → a voice made from what's on this PC, to hear and save. */
export const DesignVoicePanel: React.FC<{ studio: Studio; onSaved: (id: string) => void; onOpenModels: () => void }> = ({ studio, onSaved, onOpenModels }) => {
  const [desc, setDesc] = useState('');
  const [name, setName] = useState('');
  const [clip, setClip] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const catalog = useMemo(() => LIBRARY.filter((e) => e.kind === 'voice' && e.builtin).map((e) => ({ id: e.id, title: e.title })), []);
  const design: VoiceDesign | null = useMemo(() => (desc.trim() ? designVoice(desc, studio.options, catalog) : null), [desc, studio.options, catalog]);
  const [getting, setGetting] = useState<string | null>(null);
  const option = (d: VoiceDesign): VoiceOption => ({ ...d.base, speed: d.speed, effects: d.effects, delivery: d.delivery });
  const hear = async () => {
    if (!design) return;
    setBusy(true); setErr(null);
    try { const r = await speakWith(option(design), 'Hello! This is the voice you described. How do I sound?'); if (clip) void deleteMedia(clip).catch(() => undefined); setClip(r.path); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const save = () => {
    if (!design) return;
    const v = studio.addVoice({ name: name.trim() || desc.trim().slice(0, 40), model: design.base.model, speaker: design.base.speaker, speed: design.speed, effects: withEffects(design.effects), delivery: design.delivery, design: desc.trim() });
    studio.setSelected(v.id); onSaved(v.id);
  };
  if (!studio.options.some((o) => !o.mine && o.ready)) return <Banner tone="info" action={<Btn size="sm" onClick={onOpenModels}>Get Voices</Btn>}>Describing a voice starts from the built-in voices. Get Kokoro (English) or a Piper voice for your language first.</Banner>;
  return (
    <div className="space-y-3">
      <TextInput value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. Warm older man, slow, British" aria-label="Describe the voice" />
      {!desc && <div className="flex flex-wrap gap-1.5">{DESIGN_EXAMPLES.map((x) => <button key={x} type="button" onClick={() => setDesc(x)} className="h-7 px-2.5 rounded-full text-[12px] bg-[var(--hover)] hover:bg-[var(--pressed)]">{x}</button>)}</div>}
      {design && (
        <div className="p-3 rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] space-y-2">
          <p className="text-[13px]"><Sparkles className="inline w-3.5 h-3.5 mr-1 text-[var(--color-accent-fill)]" />{design.why.join(' · ')}</p>
          {design.missing.length > 0 && (
            <div className="text-[12px] text-[var(--c-orange)] space-y-1.5">
              <p>Not on this PC yet: {design.missing.join(', ')}. Until then it uses the closest voice above.</p>
              {design.get
                ? getting === design.get.id
                  ? <p className="text-[var(--color-text-muted)]">Downloading {design.get.title}. It joins the voices when it’s done; describe the voice again then.</p>
                  : <Btn size="sm" icon={<Download className="w-3 h-3" />} onClick={() => { const g = design.get!; setGetting(g.id); void installModel(g.id).catch((e) => { setGetting(null); setErr((e as Error).message); }); }}>Get {design.get.title}</Btn>
                : <button type="button" className="underline" onClick={onOpenModels}>Get more voices</button>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Btn size="sm" loading={busy} icon={<Volume2 className="w-3 h-3" />} onClick={() => void hear()}>Hear It</Btn>
            <div className="flex-1 min-w-[160px]"><TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)" aria-label="Name for the voice" /></div>
            <Btn size="sm" variant="primary" icon={<Check className="w-3 h-3" />} onClick={save}>Save Voice</Btn>
          </div>
          {clip && <ClipAudio key={clip} path={clip} autoPlay />}
        </div>
      )}
      {err && <Banner tone="error">{err}</Banner>}
      <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">Lotus starts from the closest voice on this PC (language, accent, man or woman) and shapes it: pitch, pace, tone and mood. It doesn’t invent a brand-new voice. To sound like a particular person, copy a voice from a recording of them (with their permission) in Copy a Voice.</p>
    </div>
  );
};

/** A voice's personality for calls and read-aloud: a ready-made one or your own words. */
export const PersonalityPanel: React.FC<{ value?: string; onChange: (persona: string, delivery?: Delivery) => void }> = ({ value, onChange }) => {
  const match = PERSONALITIES.find((p) => p.persona === value);
  return (
    <div className="space-y-2">
      <Select aria-label="Personality" value={match?.id ?? (value ? 'own' : '')} onChange={(e) => { const p = PERSONALITIES.find((x) => x.id === e.target.value); if (p) onChange(p.persona, p.delivery); else if (!e.target.value) onChange(''); }}>
        <option value="">None (Lotus’s usual way)</option>
        {PERSONALITIES.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        {value && !match && <option value="own">Your own</option>}
      </Select>
      <TextArea rows={3} value={value ?? ''} onChange={(e) => onChange(e.target.value)} placeholder="Or write how this voice behaves: “A grumpy but kind old sailor who tells sea stories.”" aria-label="Personality in your words" />
      <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">On a call with this voice, the chat model takes on this personality. A ready-made one also sets a matching mood.</p>
    </div>
  );
};

/** Every voice engine Lotus can use, what each is good at, and whether it fits this PC. */
export const EngineList: React.FC<{ inUse?: string; onOpenModels: () => void }> = ({ inUse, onOpenModels }) => {
  const b = useBuiltins();
  const m = b.machine;
  const pc = m ? { gpu: m.gpu, vramGb: m.vramGb, ramGb: m.ramGb, os: m.os } : null;
  // 0.38 (critique #9): Kokoro had a green dot and "Built into Lotus" without being downloaded. The dot
  // still says whether it suits this PC; the line under it now says whether it is here.
  const here = new Set(b.models.filter((x) => x.kind === 'voice').map((x) => LIBRARY.find((e) => e.id === (x.entryId ?? x.id))?.voice?.engine).filter(Boolean).map((x) => (x === 'pocket' ? 'pocket-tts' : x === 'zonos' ? 'zonos3-mini' : x)) as string[]);
  return (
    <div className="rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] divide-y divide-[var(--sep)]">
      {VOICE_ENGINES.map((e) => {
        const f = engineFit(e, pc);
        return (
          <div key={e.id} className="p-3 flex items-start gap-3">
            <span aria-hidden="true" className={cx('mt-1.5 w-2 h-2 rounded-full shrink-0', f.fits === 'yes' ? 'bg-[var(--c-green)]' : f.fits === 'slow' ? 'bg-[var(--c-orange)]' : 'bg-[var(--c-red)]')} />
            <div className="flex-1 min-w-0">
              <p className="text-[13px] font-medium">{e.name}{inUse && engineOf(inUse) === e.id ? <span className="ml-1.5 text-[12px] font-normal text-[var(--color-accent-vibrant)]">in use</span> : null}{e.clones ? <span className="ml-1.5 text-[12px] font-normal text-[var(--color-text-muted)]">copies voices</span> : null}</p>
              <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">{e.goodAt}. {e.languages}. {f.note}</p>
              <p className="text-[12px] text-[var(--color-text-muted)]">
                {e.how === 'built-in'
                  ? here.has(e.id) ? <span className="text-[var(--c-green)] font-medium">Downloaded</span> : <>Runs in Lotus · <span className="font-medium text-[var(--color-text-main)]">not downloaded yet</span></>
                  : e.how === 'one-click' ? 'One-click install' : e.how === 'separate app' ? 'Separate app' : 'Part of your system'} · {e.licence}</p>
            </div>
          </div>
        );
      })}
      <div className="p-3"><Btn size="sm" icon={<Wand2 className="w-3 h-3" />} onClick={onOpenModels}>Get Voices and Engines</Btn></div>
    </div>
  );
};
