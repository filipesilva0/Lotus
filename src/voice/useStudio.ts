// State and actions for the Voice page with Lotus's own engine (0.8.2). Saved through `kv`:
//   lotus.voice.mine.v1      your voices (MyVoice[])
//   lotus.voice.selected.v1  the voice option in use (also used for spoken notices)
//   lotus.voice.stories.v1   stories (Story[])
//   lotus.voice.builtin.v1   spoken clips and dictations (history)

import { useCallback, useEffect, useMemo, useState } from 'react';
import { kv } from '../lib/store';
import { uid } from '../lib/persist';
import { deleteMedia, loadMedia, saveMedia } from '../lib/core';
import { builtinsNow, InstalledModel, useBuiltins } from '../lib/builtins';
import { entryById } from '../models/library';
import { builtinSpeech } from './voice';
import { GSV_KEY, gsvModel } from './gptsovits';
import { applyEffects, clipSeconds, joinClips } from './render';
import { GSV_LANG_CODES, deliveryChunks, hasDeliveryTags, isNeutral, planDelivery, type Delivery, type DeliveryPart } from './studio2';
import { HISTORY_EVENT } from './stt';
import { proUnlocked, usePro } from '../lib/pro';
import { addEffects, callEffects, chunkText, effectsNeutral, pitchRate, Segment, Effects, MyVoice, pickVoice, Story, VoiceModel, VoiceOption, voiceOptions, withEffects } from './studio';

export const MINE_KEY = 'lotus.voice.mine.v1';
export const SELECTED_KEY = 'lotus.voice.selected.v1';
export const STORIES_KEY = 'lotus.voice.stories.v1';
export const HISTORY_KEY = 'lotus.voice.builtin.v1';

export interface Clip { id: string; text: string; path: string; voice: string; voiceId?: string; seconds?: number; fav?: boolean; ts: number }
export interface Transcript { id: string; text: string; model: string; source?: string; seconds?: number; segments?: (Segment & { speaker?: number })[]; /** 0.32: who said what was found. */ speakers?: boolean; /** 0.32: names you gave the speakers ('1' → 'Ana'). */ speakerNames?: Record<string, string>; fav?: boolean; ts: number; /** Language Whisper heard or was told (0.9.6). */ language?: string; /** Translations made by the chat model (0.9.6). */ translations?: { lang: string; text: string; ts: number }[] }

const read = <T,>(key: string, fallback: T): T => { try { const v = kv.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; } };
const write = (key: string, v: unknown) => kv.setItem(key, JSON.stringify(v));

/** Installed voice models as the studio sees them. */
export function voiceModels(models: InstalledModel[]): VoiceModel[] {
  return [...models.filter((m) => m.kind === 'voice').map((m) => {
    const spec = m.entryId ? entryById(m.entryId)?.voice : undefined;
    return { id: m.id, title: m.title, entryId: m.entryId, speakers: spec?.speakers ?? [], clones: !!spec?.clones, needsReferenceText: !!spec?.needsReferenceText };
  }), ...gsvModel()]; // GPT-SoVITS once its folder is picked (0.15.0)
}

/** The voice option in use right now, outside React (spoken notices, the island). */
export function currentVoice(): VoiceOption | null {
  return pickVoice(voiceOptions(voiceModels(builtinsNow().models), read<MyVoice[]>(MINE_KEY, []), { proLocked: !proUnlocked() }), kv.getItem(SELECTED_KEY));
}

/** (0.43) The names of the voices that are ready, outside React (Chat's video plans). */
export function readyVoiceNames(): string[] {
  return voiceOptions(voiceModels(builtinsNow().models), read<MyVoice[]>(MINE_KEY, []), { proLocked: !proUnlocked() }).filter((o) => o.ready).map((o) => o.name);
}

/** The effects picked on the Speak page (its Effects button and settings). */
export const SPEAK_FX_KEY = 'lotus.voice.fx.v1';
export function speakPageEffects(): Effects {
  try { return withEffects(JSON.parse(kv.getItem(SPEAK_FX_KEY) || '{}')); } catch { return withEffects(); }
}
/** What a call sounds like with this voice: its own effects plus the Speak page's, without Echo and fades (0.21.1). */
export const callVoiceEffects = (v: VoiceOption): Effects => callEffects(addEffects(v.effects, speakPageEffects()));

/**
 * Speaks `text` with a voice option: long texts in parts (joined), cloning voices with their
 * recording, then the voice's effects and any extra ones. Saves the result in Lotus Studio/Audio.
 * 0.32: a delivery (mood and energy, the voice's own unless given) and tags in the text ([pause],
 * [whisper]…) shape each part; `language` is what a copied voice speaks in (GPT-SoVITS).
 */
export async function speakWith(v: VoiceOption, text: string, o: { speed?: number; effects?: Partial<Effects>; /** These effects instead of the voice's own (calls). */ only?: Effects; steps?: number; delivery?: Partial<Delivery> | null; language?: string; signal?: AbortSignal } = {}): Promise<{ path: string; seconds: number }> {
  const delivery = o.delivery === undefined ? (v.delivery as Partial<Delivery> | undefined) : o.delivery;
  const shaped = !isNeutral(delivery) || hasDeliveryTags(text);
  const parts: DeliveryPart[] = shaped ? deliveryChunks(planDelivery(text, delivery)) : chunkText(text).map((t) => ({ text: t, speed: 1, pitch: 0, fx: {}, pause: 0.25 }));
  if (!parts.some((p) => p.text)) throw new Error('There is nothing to say.');
  const lead = parts[0] && !parts[0].text ? parts[0].pause : 0;
  const spoken = parts.filter((p) => p.text);
  const temp: string[] = [];
  const language = o.language ?? (v.language ? GSV_LANG_CODES[v.language] ?? v.language : undefined);
  try {
    const blobs: Blob[] = [];
    for (const p of spoken) {
      if (o.signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      // A tape pitch change also speeds the voice up, so the engine is asked to speak a little slower.
      const speed = Math.max(0.5, Math.min(2, (o.speed ?? v.speed ?? 1) * p.speed / pitchRate(p.pitch)));
      const m = await builtinSpeech(p.text, { voice: v.model, speaker: v.speaker, speed, reference: v.reference, referenceText: v.referenceText, steps: o.steps ?? v.steps, language });
      temp.push(m.path);
      let b = await loadMedia(m.path);
      const partFx = p.pitch ? { ...p.fx, pitch: p.pitch } : p.fx;
      if (!effectsNeutral(partFx)) b = await applyEffects(b, partFx);
      blobs.push(b);
    }
    const fx = o.only ?? addEffects(v.effects, o.effects);
    // One part and no effects: keep the engine's own file.
    if (blobs.length === 1 && !lead && effectsNeutral(fx) && !shaped) { const path = temp.pop()!; return { path, seconds: await clipSeconds(blobs[0]) }; }
    let out = await joinClips(blobs, spoken.slice(0, -1).map((p) => p.pause), lead);
    if (!effectsNeutral(fx)) out = await applyEffects(out, fx);
    const saved = await saveMedia(out, text.slice(0, 30) || 'speech');
    return { path: saved.path, seconds: await clipSeconds(out) };
  } finally {
    for (const p of temp) void deleteMedia(p).catch(() => undefined);
  }
}

export function useStudio() {
  const b = useBuiltins();
  const [gsvTick, setGsvTick] = useState(0);
  useEffect(() => { const on = () => setGsvTick((n) => n + 1); window.addEventListener(GSV_KEY, on); return () => window.removeEventListener(GSV_KEY, on); }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const models = useMemo(() => voiceModels(b.models), [b.models, gsvTick]);
  const [mine, setMine] = useState<MyVoice[]>(() => read(MINE_KEY, []));
  const [selected, setSelectedRaw] = useState<string | null>(() => kv.getItem(SELECTED_KEY));
  const [stories, setStories] = useState<Story[]>(() => read(STORIES_KEY, []));
  const [history, setHistory] = useState<{ clips: Clip[]; transcripts: Transcript[] }>(() => ({ clips: [], transcripts: [], ...read(HISTORY_KEY, {}) }));

  // Other windows (the island) and the core may write these keys too.
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key === MINE_KEY) setMine(read(MINE_KEY, []));
      if (e.key === STORIES_KEY) setStories(read(STORIES_KEY, []));
      if (e.key === SELECTED_KEY) setSelectedRaw(kv.getItem(SELECTED_KEY));
    };
    // Long transcriptions finish in the background (voice/stt.ts) and add to the history.
    const reload = () => setHistory(() => ({ clips: [], transcripts: [], ...read(HISTORY_KEY, {}) }));
    window.addEventListener('storage', on);
    window.addEventListener(HISTORY_EVENT, reload);
    return () => { window.removeEventListener('storage', on); window.removeEventListener(HISTORY_EVENT, reload); };
  }, []);

  const pro = usePro();
  const options = useMemo(() => voiceOptions(models, mine, { proLocked: !pro.unlocked }), [models, mine, pro.unlocked]);
  const voice = pickVoice(options, selected);
  const setSelected = useCallback((id: string) => { setSelectedRaw(id); kv.setItem(SELECTED_KEY, id); }, []);

  const saveMine = useCallback((fn: (l: MyVoice[]) => MyVoice[]) => setMine((l) => { const n = fn(l); write(MINE_KEY, n); return n; }), []);
  const addVoice = useCallback((v: Omit<MyVoice, 'id' | 'created'>) => { const nv: MyVoice = { ...v, id: uid('voice'), created: Date.now() }; saveMine((l) => [nv, ...l]); return nv; }, [saveMine]);
  const patchVoice = useCallback((id: string, p: Partial<MyVoice>) => saveMine((l) => l.map((v) => (v.id === id ? { ...v, ...p } : v))), [saveMine]);
  const removeVoice = useCallback((id: string) => {
    const v = read<MyVoice[]>(MINE_KEY, []).find((x) => x.id === id);
    saveMine((l) => l.filter((x) => x.id !== id));
    if (v?.reference) void deleteMedia(v.reference).catch(() => undefined);
  }, [saveMine]);

  const saveStories = useCallback((fn: (l: Story[]) => Story[]) => setStories((l) => { const n = fn(l); write(STORIES_KEY, n.slice(0, 100)); return n; }), []);
  const saveHistory = useCallback((fn: (h: { clips: Clip[]; transcripts: Transcript[] }) => { clips: Clip[]; transcripts: Transcript[] }) =>
    setHistory((h) => { const n = fn(h); write(HISTORY_KEY, { clips: n.clips.slice(0, 300), transcripts: n.transcripts.slice(0, 300) }); return n; }), []);

  return { builtins: b, models, mine, options, voice, selected, setSelected, addVoice, patchVoice, removeVoice, stories, saveStories, history, saveHistory };
}
export type Studio = ReturnType<typeof useStudio>;
