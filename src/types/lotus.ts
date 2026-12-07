import type { ThinkLevel } from '../chat/thinkLevel';
/** Pages. Five workspaces, one per petal of the logo (Research moved into Chat in session 8), plus Engines & Models. */
export type ViewMode = 'chat' | 'work' | 'images' | 'voice' | 'video' | 'tasks' | 'assistant' | 'engines';

export interface ChatSource { n: number; title: string; url: string; repo?: string; year?: number }
export interface ChatToolCall {
  id: string; label: string; status: 'running' | 'done' | 'error' | 'waiting' | 'denied'; detail?: string;
  /** Agent steps (session 15): the tool's name, the run it belongs to, what it is about to do (while waiting
   *  for Allow / Deny) and the images or audio it saved (Lotus Studio paths). Older lookup steps have none. */
  tool?: string; runId?: string; ask?: string; media?: string[];
  /** While waiting: the rule "Always Allow" would save (absent when it isn't offered). */
  always?: string;
  /** 0.20.0: the step worked but found nothing (a search with 0 results): shown grey, not green. */
  empty?: boolean;
  /** 0.27: a plan (plan.set): its steps; `planAsk` while it waits for Go Ahead. */
  plan?: string[]; planAsk?: boolean;
}
export interface ChatMemoryEvent { kind: 'memory' | 'instruction'; text: string; itemId: string; status: 'saved' | 'confirmed' | 'forgotten' }
export interface ChatFileRef { name: string; kind: 'image' | 'text'; url?: string }

export interface ChatMessage {
  id: string;
  /** Things the reply says Lotus did that no step did ("no step, no claim", session 15). */
  unverified?: string[];
  /** Reasoning tokens from thinking models, and how long the model thought. */
  thinking?: string;
  thinkingMs?: number;
  tools?: ChatToolCall[];
  sources?: ChatSource[];
  /** 0.33 "Save this as a skill" on this reply. */
  skillSaved?: { status: 'saving' | 'saved' | 'error'; id?: string; name?: string; error?: string };
  /** 0.33: the web gave few results, or from one site only (shown under the sources). */
  sourcesThin?: boolean;
  memoryEvent?: ChatMemoryEvent;
  /** Base64 images for vision models. Held in memory only (never persisted). */
  images?: string[];
  files?: ChatFileRef[];
  /** The user's answer to an install the model proposed (session 11). */
  install?: { status: 'allowed' | 'denied' | 'failed'; error?: string };
  /** The user's answer to an image the model proposed (0.10.1): Yes started it in Images. */
  imageGen?: { status: 'yes' | 'no' };
  /** The user's answer to a video the model planned (0.43): Yes started it on the Video page. */
  videoGen?: { status: 'yes' | 'no' };
  /** Earlier versions when the model rethought its answer (Rethink, 0.9.1), oldest first. */
  drafts?: string[];
  /** The reply was cut short because the user steered or pressed Stop. */
  interrupted?: boolean;
  /** Set on the first message of a tail that has alternatives: `< 1 / 3 >`. Each list entry is a full tail. */
  branch?: { list: ChatMessage[][]; index: number };
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  attachment?: {
    type: 'image';
    url: string;
    name: string;
  };
  tokensPerSec?: number;
  durationMs?: number;
  isStreaming?: boolean;
  /** What long-term memory contributed to this reply (shown under it so recall is never hidden). */
  recall?: { memories: number; sessions: number; skills: string[]; skillIds?: string[]; projectFiles: number };
  /** The reply came from Thinking mode (several passes) or used web results. */
  mode?: { thinking?: boolean; web?: boolean; /** 0.24: the thinking level used. */ think?: ThinkLevel };
  /** The answer the user picked on this reply's options card (session 7). */
  pollAnswer?: string;
  /** Thumbs up / down on a reply, and the note shown after the click (session 13). */
  feedback?: 'good' | 'bad';
  feedbackNote?: string;
  /** 0.29: answers from several models side by side (chat/compare.ts); content is the combined reply, if any. */
  compare?: import('../chat/compare').CompareData;
  /** 0.29: who wrote this reply, when it came from a comparison ("Fast coder · On this PC"). */
  from?: string;
  /** 0.29: in a side-by-side chat, which side this reply belongs to. */
  lane?: 0 | 1;
  /** 0.29: why a side-by-side reply hasn't started yet ("Starts when the answer before it finishes"). */
  wait?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  model: string;
  updatedAt: string;
  unreadCount?: number;
  messages: ChatMessage[];
  category: string;
  modelTag?: string;
  /** Creation/update time in ms, used to group the history (Today, Yesterday…). */
  ts: number;
  pinned?: boolean;
  folderId?: string;
  /** Incognito threads are never written to disk and do not create memories. */
  incognito?: boolean;
  /** Files mounted into this thread; their enabled chunks are sent with every request. */
  context?: ContextItem[];
  /** Search academic sources before answering (sends keywords to arXiv, PubMed, OpenAlex). */
  searchSources?: boolean;
  /** Real token count of the last request (prompt + reply), from Ollama. */
  usedTokens?: number;
  /** Memory is on unless this is true: recall (reading) and learning (writing) are both suspended. */
  memoryOff?: boolean;
  /** Before 0.24: Thinking on/off (on = High). Read it through `thinkLevelOf`, which prefers `thinkLevel`. */
  thinking?: boolean;
  /** 0.24: how much the model thinks before answering (src/chat/thinkLevel.ts). */
  thinkLevel?: ThinkLevel;
  /** Search the web before answering. */
  webSearch?: boolean;
  /** Workspace folder for this chat; its context files (SOUL.md, memory.md, AGENTS.md…) are applied. */
  folder?: string;
  /** Context files the user switched off for this chat (relative paths). */
  folderOff?: string[];
  /** Title Lotus set itself (first words, then the auto-rename). A different title was set by the user and is never replaced. */
  autoTitle?: string;
  /** 0.25: "Go back to here": the chat shows only the first `rewindAt` messages; the next message starts a new version there. */
  rewindAt?: number;
  /** 0.25: this chat was branched from another one, at that chat's message `msgId`. */
  branchOf?: { id: string; msgId: string; title: string };
  /** 0.25: the personality for this chat ('' or missing = the default soul only). See chat/personalities.ts. */
  personalityId?: string;
  /** 0.25: how replies are written in this chat; missing = the default in Settings (chat/replyStyle.ts). */
  replyStyle?: ReplyStyle;
  /** 0.29: every message in this chat is answered by the models picked in Compare (settings.compare). */
  compareOn?: boolean;
  /** 0.29: two chats side by side, each with its own model (a preset, 'current' or 'model:<id>'). */
  split?: { picks: [string, string]; labels?: [string, string] };
}

export type ReplyStyle = 'normal' | 'concise' | 'explanatory' | 'learning' | 'proactive';
export interface Personality { id: string; name: string; prompt: string; builtin?: boolean }
/** 0.25: a saved prompt run with a slash, like /summarise. `{input}` is replaced by what follows the command. */
export interface CommandTemplate { id: string; name: string; prompt: string; help: string; builtin?: boolean }

export interface ContextChunk { id: string; text: string; on: boolean; /** 0.33: the page, slide or sheet it starts on ("page 12"). */ page?: string }
export interface ContextItem { id: string; name: string; kind: 'file' | 'source'; url?: string; chunks: ContextChunk[] }
export interface ChatFolder { id: string; name: string; /** 0.25: one of chat/folders.ts FOLDER_COLOURS. */ color?: string }
export interface MemoryItem {
  id: string; text: string; kind: 'memory' | 'instruction'; ts: number;
  /** 'user' = the user said "remember…"; 'auto' = Lotus learned it from a conversation. */
  source?: 'user' | 'auto';
  /** How many replies used it (recall), and when it last changed. */
  uses?: number; updated?: number;
  /** 0.22: which layer it lives in (absent = long-term, as everything saved before 0.22). See memory/layers.ts. */
  tier?: MemoryTier;
  /** Chat notes ('chat' tier): the chat they belong to. */
  chatId?: string;
  /** When a reply last recalled it. */
  lastUsed?: number;
  /** 0.33: why Lotus remembered it ("You said you moved to Porto"), and the chat it was learned in. */
  why?: string;
  fromChat?: string;
  /** 0.37: a note about the work in a chat (a story's world, a project's details), not about the user.
   *  It lives in the chat's notes, shared with the other chats in the same sidebar folder (`folderId`). */
  about?: 'work';
  folderId?: string;
}
export type MemoryTier = 'long' | 'short' | 'chat';

/** Accent palettes. Since session 8 each page has its own (one petal of the logo per page); there is no user choice. */
export type ColorPalette = 'blue' | 'amber' | 'purple' | 'green' | 'pink' | 'red' | 'yellow' | 'graphite';
/** Light, dark, or follow the operating system. */
export type Appearance = 'auto' | 'light' | 'dark';
export type FontFamily = 'jakarta' | 'inter' | 'outfit' | 'mono';
export type FontSize = 'sm' | 'md' | 'lg';

/** 0.28: an OpenAI-style cloud service (services/cloud.ts). */
export interface CloudProvider { id: string; name: string; url: string; keys?: string; custom?: boolean }

export interface LotusSettings {
  /** 'auto' follows Windows' light/dark setting live. Replaces the old `darkMode` boolean (migrated on load). */
  appearance: Appearance;
  lotusFolderPath: string;
  keepEnginesRunningOnQuit: boolean;
  /** 0.18.0: shows the enthusiast settings (Engines, Advanced: cloud keys, MCP, local API). Off for new installs. */
  advancedMode?: boolean;
  selectedModel: string;
  /** The model voice calls use (0.21.6); empty or missing = the chat model. */
  callModel?: string;
  temperature: number;
  topP: number;
  contextWindow: number;
  frequencyPenalty: number;
  presencePenalty: number;
  topK: number;
  stopSequences: string[];
  /** null = random each time */
  seed: number | null;
  maxTokens: number;
  systemPrompt: string;
  streamingEnabled: boolean;
  reasoningBlockMode: 'collapsed' | 'expanded' | 'hidden';
  sendOnEnter: boolean;
  autoScroll: boolean;
  codeCopyLanguage: boolean;
  vramCapPercent: number;
  comfyUiIdleStopMinutes: number;
  defaultTtsVoice: string;
  ttsRate: number;
  autoReadResponses: boolean;
  whisperLanguage: string;
  density: 'comfortable' | 'compact';
  fontFamily: FontFamily;
  fontSize: FontSize;
  // ── Local execution layer (session 5) ──
  /** Which local server answers chat: Lotus's own (built in, session 17), Ollama, or a llama.cpp `llama-server` you run. */
  llmBackend: 'builtin' | 'ollama' | 'llamacpp';
  /** Which engine makes images: Lotus's own (stable-diffusion.cpp) or ComfyUI. */
  imageEngine: 'builtin' | 'comfyui';
  /** Which engine speaks and listens: Lotus's own (sherpa-onnx) or Voicebox. */
  voiceEngine: 'builtin' | 'voicebox';
  /** Built-in voice: the voice model id and speaker number. */
  builtinVoice: string;
  builtinSpeaker: number;
  /** Built-in dictation (speech to text) model id. */
  builtinDictation: string;
  /** Rethink (Nemotron, Chat → right panel): answers written in total, 1 = no rethinking (chat/rethink.ts). */
  rethink: number;
  /** Ollama and Voicebox keep their models in Lotus Studio/Models when Lotus starts them (session 17). */
  engineModelsInStudio?: boolean;
  llamacppUrl: string;
  /** Scale context size, chunking and background-agent count to free video memory. */
  autoScale: boolean;
  /** Video memory kept free for the desktop, games and other apps (MB). */
  vramReserveMb: number;
  /** Upper bound for background agents, whatever the GPU allows. */
  maxSubagents: number;
  // ── Chat modes ──
  /** 'auto' = Lotus Search (several engines); 'duckduckgo', the old default, means the same now. */
  webSearchProvider: 'auto' | 'duckduckgo' | 'searxng';
  searxngUrl: string;
  /** How many result pages Web search opens and reads. */
  webPagesToRead: number;
  // ── Memory & skills ──
  /** Learn facts and preferences from conversations (memory toggle must also be on). */
  autoMemory: boolean;
  /** Write and refine skills after complex tasks. */
  autoSkills: boolean;
  /** Search past conversations for relevant context. */
  sessionRecall: boolean;
  // ── Background tasks (session 7) ──
  /** Model for housekeeping work: memory learning, skill writing and chat titles. '' = the chat model. */
  backgroundModel: string;
  /** Give new chats a short title after the first reply (uses the background model). */
  autoRename: boolean;
  // ── Tools (session 15: the agent in the core) ──
  /** Let chat models use tools (files, tasks, images, memory, web). Off = plain replies as before. */
  agentTools: boolean;
  /** ask = every tool call waits for Allow; risky = only changes to your files (default); auto = never asks. */
  agentApproval: 'ask' | 'risky' | 'auto';
  /** 0.27: show the plan first and wait for your OK before changing anything: never, in Work (default), or in Chat too. */
  agentPlanFirst?: 'off' | 'work' | 'always';
  /** 0.27 privacy mode: no internet at all (web search, cloud models, downloads, updates, crash reports). */
  privacyMode?: boolean;
  /** Folders the file tools may use, besides the Lotus Studio folder and a chat's own folder. */
  agentFolders: string[];
  /** Tool calls that are always refused, one rule per line (tool, tool.*, or tool:pattern). */
  agentDeny: string[];
  /** Session 16: let the agent see the screen and use the mouse and keyboard (Settings → Tools). */
  computerUse?: boolean;
  /** Session 16: let the agent drive its own Chrome window (Settings → Tools). */
  browserUse?: boolean;
  /** 0.25: how replies are written unless a chat picks its own style. */
  replyStyle?: ReplyStyle;
  /** 0.28: model presets (chat/presets.ts): a model with its settings and personality under one name. */
  modelPresets?: import('../chat/presets').ModelPreset[];
  /** 0.28: the preset picked last ('' or missing = none). */
  activePresetId?: string;
  /** 0.28: OpenAI-style cloud services you added (Settings → Models). Their keys live with the engine keys. */
  cloudProviders?: CloudProvider[];
  /** 0.29: what Compare asks (picks), and whether one model combines the answers into one reply. */
  compare?: import('../chat/compare').CompareSettings;
  /** 0.25: personalities you made (the ready-made ones live in chat/personalities.ts). */
  personalities?: Personality[];
  /** 0.25: personality for new chats ('' = none). */
  defaultPersonality?: string;
  /** 0.25: saved slash commands (/summarise…) you made or changed. */
  commandTemplates?: CommandTemplate[];
  /** Session 16: read agent questions, permission requests and "done" aloud. */
  voiceNotify?: boolean;
  /** Session 16: after reading a question aloud, listen for the spoken answer. */
  voiceAnswer?: boolean;
}

export interface GeneratedImage {
  id: string;
  url: string;
  /** The image data itself; `url` is an object URL made from it each launch. */
  blob?: Blob;
  /** Where the image is saved, relative to the Lotus Studio folder (`Images/2026-11/….png`). Session 14. */
  /** Built-in engine: the image setup that made it (session 17). */
  profile?: string;
  file?: string;
  sampler?: string;
  /** LoRAs used for this image. */
  loras?: { name: string; strength: number }[];
  denoise?: number;
  kind?: 'txt2img' | 'img2img' | 'upscale' | 'inpaint' | 'outpaint' | 'variation' | 'hires' | 'loopback' | 'grid' | 'nobg' | 'guided' | 'fix' | 'areas' | 'sketch';
  /** 0.31: the guide that steered it ("Pose", "Depth"…), when one did. */
  guide?: string;
  /** 0.30: starred in the gallery. */
  favourite?: boolean;
  /** 0.30: made as a pattern that repeats with no seams. */
  seamless?: boolean;
  /** 0.30: a short note on how it was made ("Round 2 of 4", "AI ×4 (photos)", "Steps 20 · Guidance 5"). */
  note?: string;
  prompt: string;
  negativePrompt?: string;
  seed: number;
  steps: number;
  cfg: number;
  dimensions: string;
  generationTimeSec: number;
  timestamp: string;
  checkpoint: string;
}
