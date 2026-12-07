// Videos planned in Chat (0.43), like images (imageProposal.ts).
//
// You plan a video with the assistant in Chat: what it is about, the scenes, what the voice says and
// what each scene shows. When the plan is ready the model adds a fenced ```video block with it, and
// Lotus shows a card asking "Make it in Video now?" with Yes / No. Yes opens the Video page with the
// plan in a new video and starts making it there. Nothing is made before the click.
// Pure functions only, so the core's tests can import them.

import { cleanScenes, type Scene, type VideoShape } from '../work/videoBrief';
import { findCardBlock, withoutBlock } from './looseBlock';

/** How the scenes are made: filmed by AI (real motion, slow) or a picture per scene that moves (quick). */
export type VideoKind = 'film' | 'pictures';

export interface VideoProposal {
  title: string;
  /** What it is about, in a sentence or two (the style and the feel too). */
  about: string;
  kind: VideoKind;
  scenes: Scene[];
  /** Length in seconds, 10 to 60. */
  seconds: number;
  shape: VideoShape;
  quality: 'draft' | 'final';
  /** A voice the plan asks for (a name from the list), or none to let Lotus pick. */
  voice?: string;
  /** One sentence on the choices. */
  why?: string;
}

export interface ParsedVideoProposal { text: string; proposal: VideoProposal | null; problem: string | null; pending: boolean }

/** What this computer can do, for the plan: kept up to date by App (videoChoices.ts). */
export interface VideoChoices {
  /** AI filming: the model that would film, and about how long 30 seconds takes. null: this card can't. */
  film: { model: string; ready: boolean; minutesFor30s: number } | null;
  /** Voices that are ready, by name. */
  voices: string[];
}

const SHAPES: VideoShape[] = ['16:9', '9:16', '1:1'];

/** Added to the chat's system prompt when the message is about a video. */
export function videoInstructions(c: VideoChoices): string {
  const film = c.film
    ? `This computer can film real AI footage with ${c.film.model}${c.film.ready ? '' : ' (not downloaded yet: Lotus offers it when the user says yes)'}; it is slow: about ${c.film.minutesFor30s} minutes for 30 seconds (a "draft" takes about a quarter of that).`
    : 'This computer\'s graphics card can\'t film AI footage, so use "kind":"pictures" (a picture per scene, with slow camera moves).';
  const voices = c.voices.length ? `Voices ready: ${c.voices.slice(0, 12).map((v) => `"${v}"`).join(', ')}.` : 'No voice is ready yet (Lotus will offer one).';
  return '\n\nThe user can make videos with Lotus on this computer: a narrated video where each scene is either filmed by AI or a picture that moves, with a voiceover, put together for them. ' +
    'When the user wants a video, help them plan it first: the idea, the length, the shape and the scenes (what the voice says and what each scene shows). Ask at most one short question if something important is missing; otherwise propose a good plan right away. ' +
    'When you propose the plan, write it in your reply as a short numbered list of scenes, then add a fenced code block with the language "video" at the very end of your reply. ' +
    'Lotus shows it as a card asking the user whether to make it now (Yes / No), so never claim the video was made, never use an "image" block for a video, and don\'t call any video tool. ' +
    'Its content is JSON: {"title":"<2-5 words>","about":"<what it is about, its style and feel, in one or two sentences>","kind":"film" or "pictures","seconds":<10 to 60>,"shape":"16:9", "9:16" or "1:1","quality":"final" or "draft","voice":"<a voice from the list, or leave it out>","scenes":[{"say":"<what the voice says in this scene, about 2.5 words per second>","show":"<what the scene shows: subject, action, place, camera, light>"}],"why":"<one short sentence on the choices>"}. ' +
    'Use about one scene per 5 seconds. Tall 9:16 for Shorts, Reels and TikTok; wide 16:9 for YouTube; square for feeds. ' +
    `${film} ${voices} When the user changes the plan, send the whole plan again with a new video block. One video block per reply.`;
}

const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? parseFloat(v) : NaN);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const text = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, n) : undefined);

/** Checks the model's JSON and keeps every value in a range Lotus can use. */
export function resolveVideo(raw: unknown): { proposal: VideoProposal | null; problem: string | null } {
  if (!raw || typeof raw !== 'object') return { proposal: null, problem: 'The model planned a video Lotus could not read.' };
  const r = raw as Record<string, unknown>;
  const scenes = cleanScenes(r.scenes ?? r.shots ?? r.script ?? r.lines);
  const about = text(r.about ?? r.brief ?? r.idea ?? r.description ?? r.prompt, 1200) ?? '';
  if (!scenes.length && !about) return { proposal: null, problem: 'The model planned a video without saying what is in it.' };
  const k = String(r.kind ?? r.footage ?? r.mode ?? '').toLowerCase();
  const kind: VideoKind = /film|ai|footage|motion|real/.test(k) ? 'film' : 'pictures';
  const shapeRaw = String(r.shape ?? r.aspect ?? r.aspect_ratio ?? '').replace(/\s+/g, '');
  const shape: VideoShape = SHAPES.includes(shapeRaw as VideoShape) ? shapeRaw as VideoShape
    : /tall|vertical|portrait|short|reel|tiktok/i.test(shapeRaw) ? '9:16' : /square/i.test(shapeRaw) ? '1:1' : '16:9';
  const secs = num(r.seconds ?? r.length ?? r.duration);
  // No length given: about five seconds a scene.
  const seconds = Number.isFinite(secs) ? clamp(Math.round(secs), 10, 60) : clamp((scenes.length || 6) * 5, 10, 60);
  return {
    problem: null,
    proposal: {
      title: text(r.title ?? r.name, 60) ?? (about ? about.split(/[.!?]/)[0].slice(0, 40) : 'New video'),
      about, kind, scenes, seconds, shape,
      quality: /draft|quick|fast/i.test(String(r.quality ?? '')) ? 'draft' : 'final',
      voice: text(r.voice, 80),
      why: text(r.why ?? r.reason, 240),
    },
  };
}

/** JSON meant as a video plan: scenes, or an idea with a video setting. */
export function looksLikeVideo(j: unknown): boolean {
  const o = (Array.isArray(j) ? j[0] : j) as Record<string, unknown> | undefined;
  if (!o || typeof o !== 'object') return false;
  if (Array.isArray(o.scenes ?? o.shots)) return true;
  return typeof (o.about ?? o.brief) === 'string' && ['seconds', 'shape', 'kind', 'footage', 'voice'].some((k) => k in o);
}

/** Finds the video block in a reply (a ```video block, or loose JSON that is clearly a video plan). */
export function parseVideoProposal(content: string): ParsedVideoProposal {
  const b = findCardBlock(content, ['video', 'video-plan', 'videoplan', 'video_plan'], looksLikeVideo, /"scenes"\s*:/);
  if (!b) return { text: content, proposal: null, problem: null, pending: false };
  if (b.pending) return { text: content.slice(0, b.start).trimEnd(), proposal: null, problem: null, pending: true };
  const rest = withoutBlock(content, b);
  if (b.broken) return { text: rest, proposal: null, problem: 'The model planned a video Lotus could not read.', pending: false };
  const raw = Array.isArray(b.json) ? b.json[0] : b.json;
  return { text: rest, pending: false, ...resolveVideo(raw) };
}

const VIDEO_WORDS = /\b(videos?|clips?|films?|filming|footage|reels?|shorts|tiktoks?|movies?|trailers?|vlogs?|youtube|animat\w*|cinematic|storyboard\w*|voiceover|narrat\w*|commercial|explainer)\b/i;

/** Whether the video instructions belong in this request: the message is about a video, or the last reply planned one. */
export function wantsVideo(query: string, lastReply = ''): boolean {
  return VIDEO_WORDS.test(query) || /```video/i.test(lastReply);
}
