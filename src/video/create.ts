// Making a new video on the Video page (0.43). Before, making lived in the editor's Presets tab as
// "Made by AI" forms that sent you to Work; now the page has a Create view with one typing box like
// Images: say what the video is about, pick how it is made, and it is made right there. The job still
// runs in Work (the assistant writes the script, picks the voice, films or draws the scenes and puts it
// together), but its progress shows on the Video page, and the finished video lands in the video's
// footage and on its timeline by itself.
// Pure (tested in core/test/v043-video-create.test.ts).

import type { VideoProposal } from '../chat/videoProposal';
import { cleanScenes, type Scene, type VideoBrief, type VideoShape } from '../work/videoBrief';

/** How the video is made. */
export type CreateKind = 'film' | 'idea' | 'pictures' | 'animate' | 'narrate';

export const KINDS: { id: CreateKind; label: string; short: string; detail: string; needs?: 'pictures' | 'picture' | 'video' }[] = [
  { id: 'film', label: 'Film it with AI', short: 'Filmed by AI', detail: 'New moving footage made on your graphics card. Real motion, but slow (minutes per second).' },
  { id: 'idea', label: 'A picture per scene', short: 'Pictures', detail: 'Lotus draws a picture for each scene and moves it gently. Quick, and works on most computers.' },
  { id: 'pictures', label: 'From my pictures', short: 'My pictures', detail: 'Your pictures become the scenes, in order, with a voiceover that tells the story.', needs: 'pictures' },
  { id: 'animate', label: 'Bring a picture to life', short: 'Picture to life', detail: 'One picture starts moving: a short clip, or a smooth loop and a GIF.', needs: 'picture' },
  { id: 'narrate', label: 'Narrate my video', short: 'Narrate', detail: 'Lotus watches your video, writes a voiceover that fits what happens, and records it.', needs: 'video' },
];
export const kindById = (id: CreateKind) => KINDS.find((k) => k.id === id) ?? KINDS[0];

export const PLACEHOLDER: Record<CreateKind, string> = {
  film: 'Describe the video… e.g. "A calm morning stretch routine by a window, soft light"',
  idea: 'What is it about? e.g. "Three stretches for back pain after work"',
  pictures: 'What story do your pictures tell? e.g. "Our new clinic, for the opening day post"',
  animate: 'What should move? e.g. "Steam rises from the cup, camera still"',
  narrate: 'What should the voiceover say? e.g. "Explain each exercise, calm and friendly"',
};

export interface CreateForm {
  kind: CreateKind;
  about: string;
  /** The planned scenes (from Chat, or written here). Empty: Lotus writes the script. */
  scenes: Scene[];
  seconds: number;
  shape: VideoShape;
  quality: 'draft' | 'final';
  /** A voice id, or 'auto'. */
  voice: string;
  /** Footage from this video's files: the pictures in order, the one picture, or the video. */
  files: string[];
  /** Film it with AI: a picture of someone to keep the same in every shot, and who they are. */
  character?: string;
  who?: string;
  loop?: boolean;
  gif?: boolean;
  original?: 'lower' | 'mute' | 'keep';
}

export const blankForm = (shape: VideoShape = '16:9'): CreateForm => ({ kind: 'idea', about: '', scenes: [], seconds: 30, shape, quality: 'final', voice: 'auto', files: [] });

export const LENGTHS = [10, 15, 30, 45, 60];

/** The kind the computer can do best when nothing was picked: AI filming only on a card that can. */
export const defaultKind = (canFilm: boolean): CreateKind => (canFilm ? 'film' : 'idea');

/** What is missing before this form can be made (in the user's words), or null. Files only; the page checks engines and models. */
export function missingFiles(f: CreateForm): string | null {
  const k = kindById(f.kind);
  if (k.needs === 'video' && !f.files.length) return 'Add the video to narrate with + first.';
  if (k.needs === 'picture' && !f.files.length) return 'Add the picture to bring to life with + first.';
  if (k.needs === 'pictures' && !f.files.length) return 'Add your pictures with + first.';
  if (!f.about.trim() && !f.scenes.some((s) => s.say || s.show) && f.kind !== 'animate' && f.kind !== 'narrate') return 'Say what the video is about first.';
  return null;
}

/** The form as the brief Work runs (videoBrief.ts). `files` are the names in the job's folder. */
export function briefFor(f: CreateForm, files: string[], voice: { id: string; name: string } | null, character?: string): VideoBrief {
  const mode = f.kind === 'film' ? 'idea' : f.kind;
  const scenes = f.kind === 'animate' || f.kind === 'narrate' ? [] : cleanScenes(f.scenes);
  return {
    mode, files, brief: f.about, voice, shape: f.shape,
    seconds: f.kind === 'animate' || f.kind === 'narrate' ? undefined : f.seconds,
    original: f.kind === 'narrate' ? f.original ?? 'lower' : undefined,
    footage: f.kind === 'film' ? 'ai' : 'stills',
    character: f.kind === 'film' ? character : undefined,
    who: f.kind === 'film' && character ? f.who : undefined,
    quality: f.kind === 'film' || f.kind === 'animate' ? f.quality : undefined,
    loop: f.kind === 'animate' ? !!f.loop : undefined,
    gif: f.kind === 'animate' ? !!f.gif : undefined,
    scenes: scenes.length ? scenes : undefined,
  };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** A plan from Chat as the form. Filming falls back to pictures on a card that can't film. */
export function formFromProposal(p: VideoProposal, o: { canFilm: boolean; voices: { id: string; name: string }[] }): CreateForm {
  const v = p.voice ? o.voices.find((x) => norm(x.name) === norm(p.voice!)) ?? o.voices.find((x) => norm(x.name).includes(norm(p.voice!)) || norm(p.voice!).includes(norm(x.name))) : undefined;
  return {
    ...blankForm(p.shape),
    kind: p.kind === 'film' && o.canFilm ? 'film' : 'idea',
    about: p.about, scenes: p.scenes, seconds: p.seconds, quality: p.quality,
    voice: v?.id ?? 'auto',
  };
}

// ── A video being made ─────────────────────────────────────────────────────

/** One video made (or being made) from the Create view, kept in the project. */
export interface Make {
  /** The Work job that makes it. */
  workId: string;
  title: string;
  kind: CreateKind;
  shape: VideoShape;
  started: number;
  /** Set once it ended. */
  state?: 'done' | 'failed' | 'stopped';
  error?: string;
  /** The finished video, copied into this project's folder. */
  file?: string;
  /** Files the job was given (so they aren't taken for its result). */
  inputs?: string[];
}

/** The parts of a Work step (src/lib/agent.ts AgentStep) this file reads; kept here so the core's type check doesn't load browser code. */
export interface MakeStep { id: string; runId: string; label: string; status: 'waiting' | 'running' | 'done' | 'error' | 'denied'; detail?: string; ask?: string }

export type MakeState = 'starting' | 'running' | 'waiting' | 'finishing' | 'done' | 'failed' | 'stopped';

export interface MakeStatus<S extends MakeStep = MakeStep> {
  state: MakeState;
  /** What it is doing now, in words. */
  now?: string;
  /** Steps finished so far, and the step list (for the card). */
  steps: { label: string; status: MakeStep['status']; detail?: string }[];
  /** A step waiting for the user's OK. */
  ask?: S;
  error?: string;
}

interface WorkLike<S extends MakeStep> { messages: { role: 'user' | 'assistant'; content: string; steps?: S[]; error?: string; pending?: boolean; ended?: number; stopped?: boolean; interrupted?: boolean }[] }

/** How a make is going, from its Work job. `running`: the job is running now. */
export function makeStatus<S extends MakeStep>(m: Make, item: WorkLike<S> | undefined, running: boolean): MakeStatus<S> {
  if (m.state === 'done') return { state: 'done', steps: [] };
  if (m.state === 'failed') return { state: 'failed', steps: [], error: m.error };
  if (m.state === 'stopped') return { state: 'stopped', steps: [] };
  const reply = item ? [...item.messages].reverse().find((x) => x.role === 'assistant') : undefined;
  const steps = (reply?.steps ?? []).map((s) => ({ label: s.label, status: s.status, detail: s.detail }));
  const ask = reply?.steps?.find((s) => s.status === 'waiting' && !!s.ask);
  const cur = reply?.steps?.filter((s) => s.status === 'running').pop();
  if (running || reply?.pending) {
    if (ask) return { state: 'waiting', steps, ask, now: ask.label };
    if (!reply || !steps.length) return { state: 'starting', steps, now: 'Writing the plan' };
    const d = cur?.detail?.trim();
    return { state: 'running', steps, now: cur ? (d && d.toLowerCase().startsWith(cur.label.toLowerCase().split(' ')[0]) ? d : d ? `${cur.label} · ${d}` : cur.label) : 'Thinking about the next step' };
  }
  if (!item || !reply) return Date.now() - m.started < 15_000 ? { state: 'starting', steps, now: 'Starting' } : { state: 'stopped', steps };
  if (reply.stopped || reply.interrupted) return { state: 'stopped', steps };
  if (reply.error) return { state: 'failed', steps, error: reply.error };
  return { state: 'finishing', steps, now: 'Bringing the video in' };
}

/** The finished video among a job's files: the newest video that isn't a single AI shot or one of the inputs. */
export function pickResult(files: { file: string; kind: string; updated: number }[], inputs: string[] = []): string | null {
  const vids = files.filter((f) => f.kind === 'video' && !inputs.includes(f.file) && /\.(mp4|webm|mov|mkv)$/i.test(f.file)).sort((a, b) => b.updated - a.updated);
  const whole = vids.find((f) => !/^shot[-_ ]?\d+\./i.test(f.file));
  return (whole ?? vids[0])?.file ?? null;
}

/** "2 min", "1 h 5 min" since it started. */
export function since(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}
