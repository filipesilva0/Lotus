// Shared island types and settings. Settings live in `kv` (lotus.db); both windows see changes through `storage` events.

import { kv } from '../lib/store';
import type { IslandSurface } from './look';
import { DEFAULT_PINS } from './actions';
import type { LyricsMode } from './lrc';
import type { Snippet } from './snippets';
import type { NotifyAfter } from './longJobs';
import type { ThoughtTo } from './thoughts';
export type IslandView = 'strip' | 'peek' | 'chat' | 'approval';
export type Mood = 'idle' | 'thinking' | 'speaking' | 'listening' | 'alert' | 'happy' | 'sleep';

export interface IslandSettings {
  enabled: boolean;
  /** Ollama model used by the island chat; empty = follow the main window's model. */
  model: string;
  /** Voicebox profile used for read-aloud; empty = the profile selected in the Voice tab. */
  voiceProfileId: string;
  /** Collapse the chat a few seconds after you click away. */
  autoCollapse: boolean;
  /** Show Claude Code activity and permission prompts. */
  agents: boolean;
  /** 0.23: push the mouse to the top centre of the screen to open the island (and it opens on that screen). */
  wake: boolean;
  /** 0.23: the quick buttons, in order (actions.ts ids, or "skill:<id>" / "routine:<id>"). */
  pins: string[];
  /** 0.23: show what's playing, with play, pause and skip. */
  media: boolean;
  /** 0.23: pause music while Lotus listens or talks (dictation, read-aloud, calls), and play it again after. */
  autoPause: boolean;
  /** 0.23: offer actions after you copy text. Off until you turn it on. */
  clipboard: boolean;
  /** 0.23: language for "Translate" on copied text. */
  translateTo: string;
  /** 0.23: a private calendar address (.ics) for "Next up"; empty = tasks and routines only. */
  calendarUrl: string;
  /** 0.23: minutes for a focus timer. */
  focusMinutes: number;
  /** 0.23: 'auto' = white island in light mode, black in dark mode; 'black' = always black.
   *  0.23.1: 'glass' = frosted glass, see-through, light or dark with Lotus. 0.25: 'white' = always white. */
  surface: IslandSurface;
  /** 0.25: the pin on the island: it stays open until you unpin it. */
  pinned: boolean;
  /** 0.25: the teleprompter: while Lotus talks, what it says shows on the island line by line. */
  prompter: boolean;
  /** 0.25: lyrics for the music playing ('listen' = Whisper on this PC; 'online' = LRCLIB first). */
  lyrics: LyricsMode;
  /** 0.25: when a call starts, offer to write it down live (asks every time; Windows). */
  callOffer: boolean;
  /** 0.26: how long the mouse rests at the top before the island opens. */
  wakeDelay: 'quick' | 'normal' | 'slow';
  /** 0.26: keep a searchable history of copied text (off until you turn it on; this PC only). */
  clipHistory: boolean;
  /** 0.26: saved snippets and links, copied (or opened) with one click. */
  snippets: Snippet[];
  /** 0.26: where a quick thought goes with Ctrl+Enter in the note box. */
  thoughtTo: ThoughtTo;
  /** 0.26: the notes file for quick thoughts (in Lotus Studio/Notes). */
  notesFile: string;
  /** 0.26: a notification when a job that ran this many minutes ends (0 = never). */
  notifyAfter: NotifyAfter;
  /** 0.26: "Ask about my screen" on the island. Off until you turn it on. */
  screenAsk: boolean;
  /** 0.26: Ctrl+Alt+L translates the selected (or copied) text on the island. */
  quickTranslate: boolean;
  /** Settings format. 2 (session 11) = the one-time "start switched off" reset has been applied. */
  schema?: number;
}

const KEY = 'lotus.island.v1';
const SCHEMA = 2;
/** The island starts switched off on every OS; turn it on in Settings or with Ctrl+Alt+T. */
const DEFAULTS: IslandSettings = {
  enabled: false, model: '', voiceProfileId: '', autoCollapse: true, agents: true,
  wake: true, pins: DEFAULT_PINS, media: true, autoPause: true, clipboard: false, translateTo: 'English', calendarUrl: '', focusMinutes: 25, surface: 'auto',
  pinned: false, prompter: true, lyrics: 'listen', callOffer: true,
  wakeDelay: 'normal', clipHistory: false, snippets: [], thoughtTo: 'memory', notesFile: 'Quick notes', notifyAfter: 3, screenAsk: false, quickTranslate: true,
  schema: SCHEMA,
};

export function loadIsland(): IslandSettings {
  try {
    const saved = JSON.parse(kv.getItem(KEY) || '{}') as Partial<IslandSettings>;
    if (saved.schema === SCHEMA) return { ...DEFAULTS, ...saved };
    // Session 11: settings saved by older builds (where the island was on by default) are switched
    // off once, so every install starts with the main window and no island. The user's later choice sticks.
    const next = { ...DEFAULTS, ...saved, enabled: false, schema: SCHEMA };
    if (Object.keys(saved).length) kv.setItem(KEY, JSON.stringify(next));
    return next;
  } catch {
    return DEFAULTS;
  }
}

export function saveIsland(patch: Partial<IslandSettings>): IslandSettings {
  const next = { ...loadIsland(), ...patch };
  kv.setItem(KEY, JSON.stringify(next));
  return next;
}

/** Fields of the main window's saved settings the island needs. */
export function mainSettings(): { model: string; systemPrompt: string; palette: string; temperature: number; appearance: 'auto' | 'light' | 'dark' } {
  try {
    const s = JSON.parse(kv.getItem('lotus.settings.v1') || '{}');
    return {
      model: s.selectedModel || 'llama3.2:3b',
      systemPrompt: s.systemPrompt || 'You are Lotus, a helpful local AI assistant.',
      palette: s.palette || 'blue',
      temperature: typeof s.temperature === 'number' ? s.temperature : 0.7,
      appearance: s.appearance === 'light' || s.appearance === 'dark' ? s.appearance : 'auto',
    };
  } catch {
    return { model: 'llama3.2:3b', systemPrompt: 'You are Lotus, a helpful local AI assistant.', palette: 'blue', temperature: 0.7, appearance: 'auto' };
  }
}

/** A task running somewhere in Lotus that deserves a pill on the island. */
export interface Activity {
  id: string;
  kind: 'image' | 'voice' | 'chat' | 'download' | 'research' | 'build';
  label: string;
  /** 0..1, omitted when indeterminate */
  progress?: number;
  done?: boolean;
  /** 0.11.0: a Work helper agent's name; shown with its face. */
  agent?: string;
  /** 0.23.1: the small word above the line ("Task", "Routine"); else the kind's word. */
  kicker?: string;
}

export interface AgentSession {
  /** 0.26: Claude Code or Codex. */
  source?: 'claude' | 'codex';
  id: string;
  project: string;
  state: 'idle' | 'working' | 'waiting' | 'done';
  note?: string;
  at: number;
}

export interface PermissionRequest {
  /** 0.26: which coding agent asked: Claude Code or Codex. */
  source?: 'claude' | 'codex';
  requestId: number;
  sessionId: string;
  project: string;
  tool: string;
  /** One-line human summary, e.g. the shell command or file path. */
  summary: string;
  detail: string;
}

export const baseName = (p?: string) => (p ? p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p : 'Claude Code');
