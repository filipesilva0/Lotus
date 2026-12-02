// 0.34 Automations: "when this happens, do that". The shapes and the pure helpers, free of React and
// of the core, so the Tasks page and the core (core/src/automations.ts) share one set of rules.
//
// An automation has one trigger and a list of steps. Each step gets what the step before it made
// (some text, and maybe a file) and passes on what it makes, so steps chain without code:
// "a recording arrives → write what is said → sum it up → save as Word → send to my phone".

import { describeCron, validateCron } from './cron';

export type TriggerKind = 'folder' | 'task_done' | 'wake' | 'git_commit' | 'schedule' | 'phone' | 'app';
export type FileKind = 'any' | 'audio' | 'video' | 'picture' | 'document';

export interface Trigger {
  kind: TriggerKind;
  /** folder, git_commit: the folder to watch (absolute). */
  folder?: string;
  /** folder: which new files count. */
  files?: FileKind;
  /** schedule: 5-field cron, this computer's local time. */
  schedule?: string;
  /** task_done: only tasks with this label (empty = any task). */
  label?: string;
  /** phone: a message that starts with this word runs it ("note" matches "note buy milk" and "/note …"). */
  word?: string;
}

export type StepKind = 'transcribe' | 'ask' | 'remove_bg' | 'make_file' | 'move' | 'card' | 'notify' | 'phone';
export type FileFormat = 'md' | 'txt' | 'docx' | 'pptx' | 'xlsx';

export interface AutoStep {
  id: string;
  kind: StepKind;
  /** ask: what to do with the text ({text}, {file}, {name}, {date}, {event} are filled in). card / notify / phone: an optional message ({text} = the result so far). */
  prompt?: string;
  /** ask: let the AI use its tools (files, tasks, memory…); risky ones still wait for Allow. */
  tools?: boolean;
  /** ask: search the web first. */
  web?: boolean;
  /** make_file: the file type. */
  format?: FileFormat;
  /** make_file, move, remove_bg: where to put the file (empty = Lotus Studio/Automations/<name>). */
  folder?: string;
  /** make_file: the file name without its extension ({name} = the trigger file's name, {date}). */
  name?: string;
}

export interface Automation {
  id: string;
  name: string;
  enabled: boolean;
  trigger: Trigger;
  steps: AutoStep[];
  created: number;
  /** Set by the core: when it last ran, and a problem with the trigger (folder missing, git not found). */
  lastRun?: number;
  problem?: string;
}

export interface AutoStepResult { kind: StepKind; label: string; ok: boolean; detail: string }
export interface AutomationRun {
  id: string;
  automationId: string;
  at: number;
  ms: number;
  ok: boolean;
  /** What set it off ("New file: talk.m4a"). */
  event: string;
  steps: AutoStepResult[];
  /** The last text the steps made (shown in the history, sent to the phone). */
  output: string;
  /** Files the steps made, absolute. */
  files: string[];
  running?: boolean;
}

/** What one step hands to the next. */
export interface Flow { text: string; file?: string; event: string; files: string[] }

export const TRIGGERS: { kind: TriggerKind; label: string; hint: string }[] = [
  { kind: 'folder', label: 'A new file arrives in a folder', hint: 'Lotus looks in the folder every few seconds. Files already there are left alone.' },
  { kind: 'task_done', label: 'A task is finished', hint: 'When Lotus finishes a task, or anyone moves one to Done.' },
  { kind: 'wake', label: 'The PC wakes up or Lotus starts', hint: 'After sleep, or when Lotus opens. At most once every 10 minutes.' },
  { kind: 'git_commit', label: 'I commit code in a git project', hint: 'Lotus checks the project for new commits every minute.' },
  { kind: 'schedule', label: 'On a schedule', hint: 'Like a routine, but with steps.' },
  { kind: 'phone', label: 'A message from my phone', hint: 'Send the word from Telegram or Discord, then the rest of the message is the text.' },
  { kind: 'app', label: 'Another app asks (Local API)', hint: 'Other apps and scripts on this PC can start it through the Local API (Settings → Advanced).' },
];

export const STEPS: { kind: StepKind; label: string; hint: string }[] = [
  { kind: 'transcribe', label: 'Write down what is said', hint: 'Turns a recording or video into text with your dictation model (Whisper).' },
  { kind: 'ask', label: 'Ask the AI', hint: 'Your chat model does something with the text: sum it up, translate it, review it, make slides from it.' },
  { kind: 'remove_bg', label: 'Remove the background', hint: 'Cuts the subject out of a picture and saves it as a PNG.' },
  { kind: 'make_file', label: 'Save as a file', hint: 'Saves the text as Markdown, plain text, Word, PowerPoint or Excel.' },
  { kind: 'move', label: 'Move the file', hint: 'Moves the file that started it (or the last file made) to another folder.' },
  { kind: 'card', label: 'Put it on the board', hint: 'Adds a card to the board’s Review column with the result.' },
  { kind: 'notify', label: 'Show a notification', hint: 'A notification on this PC.' },
  { kind: 'phone', label: 'Send to my phone', hint: 'Sends the result to Telegram or Discord (set it up under Phone).' },
];

export const triggerLabel = (k: TriggerKind) => TRIGGERS.find((t) => t.kind === k)?.label ?? k;
export const stepLabel = (k: StepKind) => STEPS.find((s) => s.kind === k)?.label ?? k;

export const FILE_EXT: Record<Exclude<FileKind, 'any'>, string[]> = {
  audio: ['.wav', '.mp3', '.m4a', '.ogg', '.oga', '.flac', '.opus', '.aac', '.wma'],
  video: ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v'],
  picture: ['.png', '.jpg', '.jpeg', '.webp', '.bmp'],
  document: ['.pdf', '.docx', '.txt', '.md', '.csv', '.xlsx', '.pptx', '.html', '.rtf'],
};

const extOf = (name: string) => (/\.[a-z0-9]{1,5}$/i.exec(name)?.[0] ?? '').toLowerCase();

/** Does a new file in a watched folder count? Half-downloaded and hidden files never do. */
export function fileMatches(name: string, kind: FileKind = 'any'): boolean {
  if (!name || name.startsWith('.') || name.startsWith('~$')) return false;
  if (/\.(crdownload|part|partial|tmp|download|opdownload)$/i.test(name) || /^desktop\.ini$|^thumbs\.db$/i.test(name)) return false;
  if (kind === 'any') return true;
  return FILE_EXT[kind].includes(extOf(name));
}

export const isAudioOrVideo = (name: string) => fileMatches(name, 'audio') || fileMatches(name, 'video');
export const isPicture = (name: string) => fileMatches(name, 'picture');

/** The phone word, cleaned: "/Note:" → "note". */
export const phoneWord = (w: string | undefined) => String(w ?? '').trim().replace(/^\/+/, '').replace(/[:\s].*$/, '').toLowerCase().slice(0, 24);

/** If a phone message starts with this automation's word, the rest of it; otherwise null. */
export function matchPhoneWord(word: string | undefined, message: string): string | null {
  const w = phoneWord(word);
  if (!w) return null;
  const m = /^\/?(\S+?)(?:@\S+)?(?:[:\s]+([\s\S]*))?$/.exec(message.trim());
  if (!m || m[1].toLowerCase().replace(/:$/, '') !== w) return null;
  return (m[2] ?? '').trim();
}

const two = (n: number) => String(n).padStart(2, '0');
export const stamp = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;

/** Fills {text}, {file}, {name}, {date}, {event} in a step's words. */
export function fillIn(template: string, f: Pick<Flow, 'text' | 'file'> & { event?: string }, now = new Date()): string {
  const base = f.file ? f.file.replace(/\\/g, '/').split('/').pop()! : '';
  return template
    .replace(/\{text\}/g, f.text)
    .replace(/\{file\}/g, base)
    .replace(/\{name\}/g, base.replace(/\.[^.]+$/, ''))
    .replace(/\{date\}/g, stamp(now))
    .replace(/\{event\}/g, f.event ?? '');
}

/** The question for an "Ask the AI" step: the words, with the text added at the end when they don't use {text}. */
export function askPrompt(prompt: string, f: Pick<Flow, 'text' | 'file'>, now = new Date()): string {
  const p = fillIn(prompt.trim() || 'Sum this up in a few short bullet points.', f, now);
  if (prompt.includes('{text}') || !f.text.trim()) return f.file && !f.text.trim() ? `${p}\n\n(The file is ${f.file}.)` : p;
  return `${p}\n\n---\n${f.text.slice(0, 60_000)}`;
}

/** A file name Windows, macOS and Linux all accept. */
export function safeFileName(raw: string, fallback = 'result'): string {
  const n = raw.replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 100);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n) || !n ? fallback : n;
}

/** Why this automation can't run as it is, or null. */
export function checkAutomation(a: Pick<Automation, 'name' | 'trigger' | 'steps'>): string | null {
  if (!a.name.trim()) return 'Give it a name.';
  const t = a.trigger;
  if (!TRIGGERS.some((x) => x.kind === t.kind)) return 'Pick what starts it.';
  if ((t.kind === 'folder' || t.kind === 'git_commit') && !t.folder?.trim()) return t.kind === 'folder' ? 'Pick the folder to watch.' : 'Pick the git project folder.';
  if (t.kind === 'schedule') { const e = validateCron(t.schedule ?? ''); if (e) return e; }
  if (t.kind === 'phone' && !phoneWord(t.word)) return 'Pick the word that starts it from your phone.';
  if (!a.steps.length) return 'Add at least one step.';
  if (a.steps.length > 12) return 'Up to 12 steps.';
  for (const s of a.steps) if (!STEPS.some((x) => x.kind === s.kind)) return 'One of the steps is not known to this Lotus.';
  return null;
}

/** One line for the list: "When a new recording arrives in Voice notes". */
export function describeTrigger(t: Trigger): string {
  const folder = t.folder ? t.folder.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() : '';
  switch (t.kind) {
    case 'folder': return `New ${t.files && t.files !== 'any' ? ({ audio: 'recording', video: 'video', picture: 'picture', document: 'document' } as const)[t.files] : 'file'} in ${folder || 'a folder'}`;
    case 'task_done': return t.label ? `A “${t.label}” task is finished` : 'A task is finished';
    case 'wake': return 'The PC wakes up or Lotus starts';
    case 'git_commit': return `A commit in ${folder || 'a git project'}`;
    case 'schedule': return validateCron(t.schedule ?? '') ? 'On a schedule' : describeCron(t.schedule!);
    case 'phone': return `“${phoneWord(t.word)}” from my phone`;
    case 'app': return 'Another app asks';
  }
}

export const describeSteps = (steps: AutoStep[]) => steps.map((s) => stepLabel(s.kind)).join(' → ');

let n = 0;
export const stepId = () => `st-${Date.now().toString(36)}${(n++).toString(36)}`;

/** Ready-made automations (the "Start from an idea" cards). Folders are filled in by the person. */
export interface AutomationIdea { id: string; name: string; blurb: string; trigger: Trigger; steps: Omit<AutoStep, 'id'>[] }
export const IDEAS: AutomationIdea[] = [
  { id: 'transcribe', name: 'Transcribe new recordings', blurb: 'Drop a voice memo or a meeting recording in a folder and get a transcript and a summary.',
    trigger: { kind: 'folder', files: 'audio' },
    steps: [{ kind: 'transcribe' }, { kind: 'make_file', format: 'txt', name: '{name} transcript' }, { kind: 'ask', prompt: 'Sum up this recording: the main points, any decisions, and any to-dos with who does them.' }, { kind: 'make_file', format: 'md', name: '{name} summary' }, { kind: 'notify' }] },
  { id: 'nobg', name: 'Cut out new photos', blurb: 'Drop a photo in a folder and get a copy with the background removed.',
    trigger: { kind: 'folder', files: 'picture' },
    steps: [{ kind: 'remove_bg' }, { kind: 'notify', prompt: 'Background removed from {file}' }] },
  { id: 'slides', name: 'Notes to slides', blurb: 'Drop meeting notes or a document in a folder and get a PowerPoint deck.',
    trigger: { kind: 'folder', files: 'document' },
    steps: [{ kind: 'ask', prompt: 'Read {file} with your tools and turn it into a short slide deck: a line with --- between slides, # for each slide title, 3 to 5 short bullets per slide.', tools: true }, { kind: 'make_file', format: 'pptx', name: '{name} slides' }, { kind: 'notify' }] },
  { id: 'review', name: 'Review my commits', blurb: 'Each time you commit code in a git project, Lotus reads the change and leaves review notes on the board.',
    trigger: { kind: 'git_commit' },
    steps: [{ kind: 'ask', prompt: 'You are reviewing a commit someone just made. Point out bugs, risky changes, missing tests and unclear names, most important first, with the file and line. Say "Looks good" if there is nothing worth fixing. Keep it short.\n\n{text}' }, { kind: 'card', prompt: 'Review · {event}' }] },
  { id: 'phone-note', name: 'Notes from my phone', blurb: 'Send “note …” to your Lotus bot and it is tidied up and saved to a notes file on this PC.',
    trigger: { kind: 'phone', word: 'note' },
    steps: [{ kind: 'ask', prompt: 'Tidy up this note from my phone (fix typos, keep my words). Reply with the note only.' }, { kind: 'make_file', format: 'md', name: 'Phone note {date}' }, { kind: 'phone', prompt: 'Saved: {text}' }] },
  { id: 'finished', name: 'Tell my phone when tasks finish', blurb: 'When Lotus finishes a task, the result is sent to your phone.',
    trigger: { kind: 'task_done' },
    steps: [{ kind: 'ask', prompt: 'Sum up this finished task for a phone message: what was done and anything I must do, in under 80 words.' }, { kind: 'phone' }] },
  { id: 'wake', name: 'Catch me up after a break', blurb: 'When the PC wakes up, Lotus checks the board and tells you what is waiting.',
    trigger: { kind: 'wake' },
    steps: [{ kind: 'ask', prompt: 'Look at my task board with your tools. In three short lines: what is waiting for my review, what is due soon, and what Lotus is working on.', tools: true }, { kind: 'notify', prompt: 'Welcome back' }] },
];

export function fromIdea(idea: AutomationIdea): Omit<Automation, 'id' | 'created'> {
  return { name: idea.name, enabled: true, trigger: { ...idea.trigger }, steps: idea.steps.map((s) => ({ ...s, id: stepId() })) };
}

// ── Phone (Telegram and Discord bots) ──────────────────────────────────────

export type PhoneApp = 'telegram' | 'discord';
export interface PhoneLink {
  on: boolean; hasToken: boolean; paired: boolean; who?: string; error?: string; state: 'off' | 'connecting' | 'waiting' | 'ready' | 'error' | 'paused';
  /** 0.35.1: the owner's own account number (Telegram user ID, Discord user ID): the only one Lotus answers. */
  ownerId?: string;
  /** 0.35.1: messages from other people that Lotus ignored since it started. */
  blocked?: number;
}
/** model: the chat model the bots use ('' = the same one as Chat). guests: also chat with other people (nothing private). */
export interface PhoneStatus { telegram: PhoneLink; discord: PhoneLink; code: string; mode: 'chat' | 'tools'; model: string; guests: boolean;
  /** 0.40: spoken replies: to your voice notes, to everything, or never. */ voice?: 'auto' | 'always' | 'off' }

/** A phone message cut into pieces the app accepts (Telegram 4096 characters, Discord 2000). */
export function splitMessage(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim() || '(no answer)';
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  out.push(rest);
  return out.slice(0, 8);
}

/** Markdown the model writes, made readable as plain phone text. */
export function phoneText(md: string): string {
  return md
    .replace(/```[a-z0-9]*\n?/gi, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
