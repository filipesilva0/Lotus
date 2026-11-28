// 0.28.0 Model presets: one name for a model with its settings and personality, like "Fast coder" or
// "Careful writer". Picking a preset next to the message box switches all of it at once. A preset can
// use a model on this PC or a cloud model with your key (it then remembers which service), and the chat
// shows clearly when messages leave the PC.
//
// DOM-free so the core's tests can import it (core/test/v028-models.test.ts). Saved in settings.modelPresets.

import type { ThinkLevel } from './thinkLevel';
import { isThinkLevel } from './thinkLevel';
import { isLocalUrl } from '../lib/netPolicy';

export interface ModelPreset {
  id: string;
  name: string;
  /** The chat model's id as the engine names it. */
  model: string;
  /** Where it runs: Lotus's own engine, Ollama, or an OpenAI-style server (a cloud service or your own). */
  backend: 'builtin' | 'ollama' | 'llamacpp';
  /** For 'llamacpp': the service's address. */
  url?: string;
  temperature: number;
  thinkLevel: ThinkLevel;
  /** 'auto' = sized to free memory; a number = that many tokens. */
  context: 'auto' | number;
  /** A personality id ('' = just the soul). */
  personalityId: string;
}

export interface PresetSettings {
  selectedModel: string; llmBackend: 'builtin' | 'ollama' | 'llamacpp'; llamacppUrl: string;
  temperature: number; autoScale: boolean; contextWindow: number;
}

/** Starting points offered when making a preset (they use whatever model is chosen now). */
export const PRESET_IDEAS: { name: string; temperature: number; thinkLevel: ThinkLevel; hint: string }[] = [
  { name: 'Fast coder', temperature: 0.2, thinkLevel: 'low', hint: 'Steady, exact answers with a little thinking.' },
  { name: 'Careful writer', temperature: 0.8, thinkLevel: 'high', hint: 'More varied wording, checks its work.' },
  { name: 'Quick helper', temperature: 0.7, thinkLevel: 'off', hint: 'Answers right away.' },
  { name: 'Deep thinker', temperature: 0.6, thinkLevel: 'max', hint: 'Thinks the longest, for hard questions.' },
];

/** A preset from what is chosen right now. */
export function presetFromCurrent(id: string, name: string, s: PresetSettings, session: { thinkLevel: ThinkLevel; personalityId?: string }): ModelPreset {
  return {
    id, name: name.trim().slice(0, 40) || 'My preset', model: s.selectedModel, backend: s.llmBackend,
    ...(s.llmBackend === 'llamacpp' ? { url: s.llamacppUrl } : {}),
    temperature: s.temperature, thinkLevel: session.thinkLevel,
    context: s.autoScale ? 'auto' : s.contextWindow, personalityId: session.personalityId ?? '',
  };
}

/** What picking a preset changes: settings for every chat, and this chat's thinking and personality. */
export function applyPreset(p: ModelPreset): { settings: Partial<PresetSettings> & { activePresetId: string }; session: { thinkLevel: ThinkLevel; thinking: boolean; personalityId: string | undefined } } {
  const think = isThinkLevel(p.thinkLevel) ? p.thinkLevel : 'off';
  return {
    settings: {
      selectedModel: p.model, llmBackend: p.backend, ...(p.backend === 'llamacpp' && p.url ? { llamacppUrl: p.url } : {}),
      temperature: Number.isFinite(p.temperature) ? Math.min(2, Math.max(0, p.temperature)) : 0.7,
      ...(p.context === 'auto' ? { autoScale: true } : { autoScale: false, contextWindow: Math.min(262144, Math.max(2048, Math.round(p.context))) }),
      activePresetId: p.id,
    },
    session: { thinkLevel: think, thinking: think !== 'off', personalityId: p.personalityId || undefined },
  };
}

/** Is a preset still what is chosen? (Changing the model by hand makes it "no preset".) */
export function presetStillOn(p: ModelPreset | undefined, s: PresetSettings): boolean {
  if (!p) return false;
  return p.model === s.selectedModel && p.backend === s.llmBackend && (p.backend !== 'llamacpp' || !p.url || p.url === s.llamacppUrl);
}

/** Does chat go to a computer other than this one? Then messages leave the PC. */
export function leavesPc(s: Pick<PresetSettings, 'llmBackend' | 'llamacppUrl'>, ollamaUrl?: string): boolean {
  if (s.llmBackend === 'builtin') return false;
  const url = s.llmBackend === 'ollama' ? ollamaUrl ?? 'http://127.0.0.1:11434' : s.llamacppUrl;
  return !!url && !isLocalUrl(url);
}

/** Where a preset runs, in words. */
export function presetWhere(p: Pick<ModelPreset, 'backend' | 'url'>, serviceName?: (url: string) => string | undefined): string {
  if (p.backend === 'builtin') return 'On this PC';
  if (p.backend === 'ollama') return 'On this PC (Ollama)';
  if (p.url && !isLocalUrl(p.url)) return `Cloud: ${serviceName?.(p.url) ?? hostOf(p.url)}`;
  return 'On this PC (your server)';
}

const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return u; } };

/** Keeps only well-formed presets (settings come from disk and backups). */
export function cleanPresets(v: unknown): ModelPreset[] {
  if (!Array.isArray(v)) return [];
  return v.filter((p): p is ModelPreset => !!p && typeof p === 'object' && typeof (p as ModelPreset).id === 'string' && typeof (p as ModelPreset).name === 'string' && typeof (p as ModelPreset).model === 'string'
    && ['builtin', 'ollama', 'llamacpp'].includes((p as ModelPreset).backend));
}
