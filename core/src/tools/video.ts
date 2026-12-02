// Video tools for Work mode (0.21): understand a video, pick a voice, make a voiceover and put a
// video together. Lotus's own take on what video skills like onetake do, built on Lotus's engines:
// Whisper (sherpa-onnx) to hear, a vision chat model to see, Lotus voices to speak, FFmpeg to cut.
//
//   voice.list       the voices the user can use: built-in speakers and their own voices
//   video.inspect    length, size and sound; a sheet of frames to look at; what is said, with times
//   video.voiceover  a script spoken line by line, laid out in time, saved as WAV + subtitles
//   video.generate   new AI footage from words (or a picture), on this computer's graphics card
//   video.make       pictures and clips joined with slow moves and crossfades, plus the voiceover,
//                    the video's own sound and music; saved as an MP4 in the work folder
//
// Consent (0.17): a voice copied from a recording is used only when its maker ticked the promise.
// Pro (0.18): copied voices follow the Pro switch, like everywhere else in Lotus.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import type { Tool, ToolCtx } from '../agent/types';
import { resolveMedia } from '../media';
import { resolveInFolders } from './files';
import { gptSovits } from '../engines/rpc';
import { tagWav } from '../../../src/lib/wavTag';
import { entryById } from '../../../src/models/library';
import { voiceOptions, type MyVoice, type VoiceModel } from '../../../src/voice/studio';
import { chunkArgs, effectFilters, frameArgs, layoutLines, mixArgs, motionFor, sceneDurations, sheetArgs, sheetTimes, sizeFor, srt, wavSeconds, type Line, type Scene } from '../video/ffmpeg';
import { encode, probe, render, runProgram, type VideoTools } from '../video/run';
import { captionsFor, exportTimeline, freeName, readMedia, type EditCtx } from '../video/editRun';
import { CAPTION_STYLES, cuesToSrt, type CaptionStyle } from '../video/edit';
import { runOp } from '../video/editService';
import { aboutTime, animatePrompt, characterPrompt, gifArgs, loopFilter, MAX_VIDEO_SECONDS, pickVideoModel, planVideo, VIDEO_FAMILIES, videoFamilyFor, videoFit, videoLadder, videoPrompt, type VideoAttempt, type VideoNeed } from '../../../src/models/videoModels';
import { LIBRARY } from '../../../src/models/library';

export const MINE_KEY = 'lotus.voice.mine.v1';
export const SELECTED_KEY = 'lotus.voice.selected.v1';
export const GSV_KEY = 'lotus.voice.gptsovits.v1';
const GSV_ID = 'gptsovits';

const LANGS: Record<string, string> = { en: 'English', pt: 'Portuguese', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', nl: 'Dutch', pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', tr: 'Turkish', zh: 'Chinese', ja: 'Japanese', ko: 'Korean', ar: 'Arabic', hi: 'Hindi', sv: 'Swedish', da: 'Danish', no: 'Norwegian', fi: 'Finnish', cs: 'Czech', el: 'Greek', ro: 'Romanian', hu: 'Hungarian', vi: 'Vietnamese', ca: 'Catalan', multi: 'many languages' };

// ── Voices ─────────────────────────────────────────────────────────────────

export interface VideoVoice {
  id: string; name: string; detail: string; languages: string[];
  mine: boolean; copied: boolean; ready: boolean; why?: string; usual: boolean;
  model: string; speaker: number; reference?: string; referenceText?: string; steps?: number; speed?: number;
  effects?: { volume?: number; bass?: number; treble?: number; normalize?: boolean };
}

/**
 * Every voice the agent may pick, built the same way as the Voice page's list. Copied voices need the
 * consent promise (voices made before 0.17 don't have it) and Pro when Pro is switched on.
 */
export function videoVoices(installed: { id: string; kind: string; title: string; entryId?: string }[], mine: MyVoice[], o: { proLocked?: boolean; gsv?: boolean; selected?: string | null } = {}): VideoVoice[] {
  const models: VoiceModel[] = installed.filter((m) => m.kind === 'voice').map((m) => {
    const spec = m.entryId ? entryById(m.entryId)?.voice : undefined;
    return { id: m.id, title: m.title, entryId: m.entryId, speakers: spec?.speakers ?? [], clones: !!spec?.clones, needsReferenceText: !!spec?.needsReferenceText };
  });
  if (o.gsv) models.push({ id: GSV_ID, title: 'GPT-SoVITS', speakers: [], clones: true, needsReferenceText: true });
  const byId = new Map(models.map((m) => [m.id, m]));
  const langsOf = (model: string) => {
    if (model === GSV_ID) return ['en', 'zh', 'ja', 'ko'];
    const m = installed.find((x) => x.id === model);
    return (m?.entryId ? entryById(m.entryId)?.voice?.languages : undefined) ?? [];
  };
  return voiceOptions(models, mine, { proLocked: o.proLocked }).map((v) => {
    const mv = v.mine ? mine.find((x) => x.id === v.id) : undefined;
    const copied = !!byId.get(v.model)?.clones;
    let ready = v.ready, why = v.why;
    if (ready && copied && !mv?.consentAt) { ready = false; why = 'It was made before Lotus asked for the consent promise. Add its recording again in Voice → Voices and tick the promise to use it.'; }
    return { id: v.id, name: v.name, detail: v.detail, languages: langsOf(v.model), mine: v.mine, copied, ready, why, usual: v.id === o.selected,
      model: v.model, speaker: v.speaker, reference: v.reference, referenceText: v.referenceText, steps: v.steps, speed: v.speed, effects: v.effects };
  });
}

const readJson = <T,>(ctx: Pick<ToolCtx, 'kvGet'>, key: string, fallback: T): T => { try { const v = ctx.kvGet(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; } };
const gsvDir = (ctx: Pick<ToolCtx, 'kvGet'>) => readJson<{ dir?: string }>(ctx, GSV_KEY, {}).dir ?? '';

export function voicesFor(ctx: ToolCtx): VideoVoice[] {
  const installed = ctx.builtins?.installed() ?? [];
  return videoVoices(installed, readJson<MyVoice[]>(ctx, MINE_KEY, []), { proLocked: ctx.proUnlocked ? !ctx.proUnlocked() : false, gsv: !!gsvDir(ctx), selected: ctx.kvGet(SELECTED_KEY) });
}

/** The voice the model named: an id from voice.list, or a name ("Heart", "my voice"). */
export function findVoice(list: VideoVoice[], raw: unknown): VideoVoice | null {
  const want = String(raw ?? '').trim().toLowerCase();
  if (!want) return list.find((v) => v.usual && v.ready) ?? list.find((v) => v.ready) ?? null;
  return list.find((v) => v.id.toLowerCase() === want)
    ?? list.find((v) => v.name.toLowerCase() === want)
    ?? list.find((v) => v.name.toLowerCase().split(' · ')[0] === want)
    ?? list.find((v) => v.name.toLowerCase().includes(want) || want.includes(v.name.toLowerCase().split(' · ')[0]))
    ?? null;
}

const voiceLine = (v: VideoVoice) => `- ${v.id} · ${v.name}${v.detail && !v.name.includes(v.detail) ? ` (${v.detail})` : ''}${v.languages.length ? ` · ${v.languages.map((l) => LANGS[l] ?? l).join(', ')}` : ''}${v.mine ? ' · the user\'s own voice' : ''}${v.copied ? ' · copied from a recording' : ''}${v.usual ? ' · the user\'s usual voice' : ''}${v.ready ? '' : ` · NOT USABLE: ${v.why}`}`;

export const voiceList: Tool = {
  name: 'voice.list', label: 'Looking at voices', risk: 'read',
  description: 'List the voices Lotus can speak with (built-in voices and the user\'s own), with language, accent and gender, so you can pick the best one for a voiceover.',
  parameters: { type: 'object', properties: { language: { type: 'string', description: 'Only voices for this language, e.g. English or pt (optional).' } } },
  async run(a, ctx) {
    if (!ctx.builtins) return { ok: false, text: 'Lotus\'s voice engine is not available here.', summary: 'No voice engine' };
    let list = voicesFor(ctx);
    const lang = String(a.language ?? '').trim().toLowerCase();
    if (lang) {
      const code = Object.entries(LANGS).find(([k, n]) => k === lang || n.toLowerCase() === lang)?.[0] ?? lang.slice(0, 2);
      const hit = list.filter((v) => v.languages.includes(code) || v.languages.includes('multi'));
      if (hit.length) list = hit;
    }
    if (!list.length) return { ok: false, text: 'No voices are downloaded yet. Tell the user to get one in Settings → Models (Kokoro has many English voices) or Voice → Voices.', summary: 'No voices yet' };
    const ready = list.filter((v) => v.ready).length;
    return { ok: true, text: `Voices (${ready} usable). Pass the id to video.voiceover. Pick by language first, then the tone the video needs (warm, calm, energetic) and gender; prefer the user's usual or own voice when it fits.\n${list.slice(0, 45).map(voiceLine).join('\n')}`, summary: `${ready} voice${ready === 1 ? '' : 's'} ready` };
  },
};

/** Speaks one line with a voice; returns WAV bytes. */
async function speakLine(ctx: ToolCtx, v: VideoVoice, text: string, language?: string): Promise<Uint8Array> {
  if (v.model === GSV_ID) {
    const ref = v.reference ? resolveMedia(ctx.studio, v.reference) : null;
    if (!ref) throw new Error(`${v.name} has no recording yet. Add one in Voice → Voices.`);
    return gptSovits(ctx.studio).speak({ dir: gsvDir(ctx), text, refAudio: ref, refText: v.referenceText, lang: language, speed: v.speed });
  }
  const b = ctx.builtins!;
  let ref: { audio: string; text?: string; steps?: number } | undefined;
  if (v.reference) {
    const audio = resolveMedia(ctx.studio, v.reference);
    if (!audio) throw new Error(`${v.name}'s recording is outside the Lotus Studio folder.`);
    ref = { audio, text: v.referenceText, steps: v.steps };
  }
  const wav = await b.speak(v.model, text, { speaker: v.speaker, speed: v.speed ?? 1, signal: ctx.signal, ref });
  try { return new Uint8Array(readFileSync(wav)); } finally { try { rmSync(wav, { force: true }); } catch { /* temp */ } }
}

// ── Files ──────────────────────────────────────────────────────────────────

export const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.gif']);
export const PICTURE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp']);
export const AUDIO_EXT = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.flac', '.opus', '.aac']);

/** ffmpeg and ffprobe, or why video work can't happen yet. */
export function videoTools(ctx: ToolCtx): VideoTools | { error: string } {
  const ffmpeg = ctx.builtins?.videoTool('ffmpeg');
  if (!ffmpeg) return { error: 'FFmpeg is not installed, so Lotus can\'t work with video yet. Tell the user to install it in Settings → Models (Lotus Engines → FFmpeg, about 165 MB), then ask again.' };
  return { ffmpeg, ffprobe: ctx.builtins!.videoTool('ffprobe') };
}

/**
 * A file the model named: something in this work's folder, a Lotus Studio picture or recording
 * ("Images/…/Output 1.png"), or a file in a folder the user opened to Lotus.
 */
export function findInput(ctx: ToolCtx, raw: unknown): string | { error: string } {
  const name = String(raw ?? '').trim().replace(/^["']|["']$/g, '');
  if (!name) return { error: 'Say which file to use.' };
  if (ctx.workDir) {
    const p = join(ctx.workDir, basename(name.replace(/\\/g, '/')));
    if (existsSync(p) && statSync(p).isFile() && !basename(p).startsWith('.')) return p;
  }
  const media = resolveMedia(ctx.studio, name.replace(/^Lotus Studio[\\/]/i, ''));
  if (media && existsSync(media)) return media;
  const r = resolveInFolders(ctx.folders, name);
  if ('error' in r) return { error: `${name}: ${r.error}` };
  if (!existsSync(r.path) || !statSync(r.path).isFile()) return { error: `There is no file ${name}. Use files.list or files.search to find it.` };
  return r.path;
}

/** A safe output name in the work folder with one of the allowed extensions. */
function outName(raw: unknown, fallback: string, exts: string[]): string {
  let n = basename(String(raw ?? '').replace(/\\/g, '/')).replace(/[\u0000-\u001f<>:"|?*]/g, '').trim();
  if (!n || n.startsWith('.')) n = fallback;
  const base = n.replace(/\.[a-z0-9]{1,5}$/i, '').slice(0, 80) || fallback.replace(/\.[^.]+$/, '');
  return `${base}${exts.includes(extname(n).toLowerCase()) ? extname(n).toLowerCase() : exts[0]}`;
}

const titleOf = (dir: string, file: string, title: string) => {
  const f = join(dir, '.titles.json');
  let t: Record<string, string> = {};
  try { t = JSON.parse(readFileSync(f, 'utf8')); } catch { /* new */ }
  t[file] = title;
  writeFileSync(f, JSON.stringify(t, null, 1));
};

const tmpDir = (ctx: ToolCtx) => {
  const d = join(ctx.workDir ?? join(ctx.studio, 'Work'), '.video', Date.now().toString(36));
  mkdirSync(d, { recursive: true });
  return d;
};

/** Removes a tool's scratch folder, and the .video folder once nothing else is using it. */
function cleanTmp(d: string) {
  rmSync(d, { recursive: true, force: true });
  try { const parent = dirname(d); if (!readdirSync(parent).length) rmSync(parent, { recursive: true, force: true }); } catch { /* in use */ }
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// ── Understanding a video ──────────────────────────────────────────────────

/** Whisper (Settings → Models → Dictation) if it is downloaded and the engine is in. */
const dictationModel = (ctx: ToolCtx) => (ctx.builtins?.engineInfo('sherpa').installed ? ctx.builtins.installed().find((m) => m.kind === 'dictation')?.id : undefined);

export const videoInspect: Tool = {
  name: 'video.inspect', label: 'Watching a video', risk: 'read',
  description: 'Understand a video (or a picture): its length and size, a sheet of frames from across it for you to look at, and what is said in it with times. Use it before scripting a voiceover for an existing video.',
  parameters: { type: 'object', properties: {
    file: { type: 'string', description: 'The video: a file in this work, in Lotus Studio, or in a folder the user opened.' },
    frames: { type: 'integer', description: 'How many frames on the sheet, 4 to 16 (default 9).' },
    at: { type: 'number', description: 'Look closely at one moment instead (seconds from the start).' },
    listen: { type: 'boolean', description: 'Write down what is said (default true).' },
  }, required: ['file'] },
  describe: (a) => `Watch ${basename(String(a.file))}`,
  async run(a, ctx) {
    const t = videoTools(ctx);
    if ('error' in t) return { ok: false, text: t.error, summary: 'FFmpeg not installed' };
    const file = findInput(ctx, a.file);
    if (typeof file !== 'string') return { ok: false, text: file.error, summary: 'File not found' };
    ctx.progress('Reading the video');
    const info = await probe(t, file, ctx.signal);
    if (!info.hasVideo && !info.hasAudio) return { ok: false, text: `${basename(file)} is not a video, picture or sound file FFmpeg can read.`, summary: 'Not a video' };
    const isPicture = PICTURE_EXT.has(extname(file).toLowerCase()) || (info.hasVideo && info.duration < 0.1);
    const tmp = tmpDir(ctx);
    try {
      const parts: string[] = [];
      parts.push(isPicture ? `${basename(file)} is a picture, ${info.width}×${info.height}.` : `${basename(file)}: ${clock(info.duration)} long (${info.duration.toFixed(1)} s)${info.hasVideo ? `, ${info.width}×${info.height}${info.fps ? `, ${Math.round(info.fps)} fps` : ''}` : ', sound only'}, ${info.hasAudio ? 'with sound' : 'no sound'}.`);
      let imageB64: string | undefined, imageNote: string | undefined;
      if (info.hasVideo) {
        ctx.progress('Taking frames');
        const out = join(tmp, 'look.jpg');
        const at = typeof a.at === 'number' ? Math.min(Math.max(0, a.at), Math.max(0, info.duration - 0.05)) : null;
        if (isPicture || at !== null) await runProgram(t.ffmpeg, frameArgs(file, at ?? 0, out), { signal: ctx.signal });
        else await runProgram(t.ffmpeg, sheetArgs(file, out, info, Number(a.frames) || 9), { signal: ctx.signal });
        imageB64 = readFileSync(out).toString('base64');
        if (isPicture) imageNote = `(Lotus) The picture ${basename(file)} is attached. Describe what you see before you use it.`;
        else if (at !== null) imageNote = `(Lotus) The frame at ${clock(at)} of ${basename(file)} is attached.`;
        else {
          const times = sheetTimes(info.duration, Number(a.frames) || 9);
          imageNote = `(Lotus) A sheet of ${times.length} frames from ${basename(file)} is attached, read left to right, top to bottom, taken at ${times.map(clock).join(', ')}. Describe each part of the video from it.`;
          parts.push(`Frame sheet attached (${times.length} frames at ${times.map(clock).join(', ')}). If you can't see pictures, say so and work from the words below.`);
        }
      }
      let transcript = '';
      if (info.hasAudio && a.listen !== false && !isPicture) {
        const model = dictationModel(ctx);
        if (!model) parts.push('What is said was not written down: no dictation model (Whisper) is downloaded. The user can get one in Settings → Models → Dictation.');
        else {
          ctx.progress('Listening');
          await runProgram(t.ffmpeg, chunkArgs(file, join(tmp, 'part%03d.wav')), { signal: ctx.signal });
          const chunks = readdirSync(tmp).filter((f) => /^part\d+\.wav$/.test(f)).sort();
          const max = 40; // about 18 minutes
          const lines: string[] = [];
          for (let i = 0; i < Math.min(chunks.length, max); i++) {
            ctx.progress(`Listening · part ${i + 1} of ${Math.min(chunks.length, max)}`);
            const text = (await ctx.builtins!.transcribe(model, join(tmp, chunks[i]), { signal: ctx.signal, warm: true }).catch((e) => { if ((e as Error).name === 'AbortError') throw e; return ''; })).trim();
            if (text) lines.push(`[${clock(i * 28)}] ${text}`);
          }
          transcript = lines.join('\n');
          parts.push(transcript ? `What is said (times are where each 28-second part starts):\n${transcript}${chunks.length > max ? `\n(Only the first ${clock(max * 28)} was written down.)` : ''}` : 'No speech was heard.');
        }
      }
      if (transcript && ctx.workDir) {
        const name = outName(`${basename(file).replace(/\.[^.]+$/, '')}-transcript.md`, 'transcript.md', ['.md']);
        writeFileSync(join(ctx.workDir, name), `# What is said in ${basename(file)}\n\n${transcript}\n`);
        titleOf(ctx.workDir, name, `Transcript · ${basename(file)}`);
        parts.push(`The transcript is saved as ${name}.`);
      }
      return { ok: true, text: parts.join('\n'), summary: isPicture ? `Picture · ${info.width}×${info.height}` : `${clock(info.duration)} video${transcript ? ' · transcript' : ''}`, data: { duration: info.duration, width: info.width, height: info.height, hasAudio: info.hasAudio, ...(imageB64 ? { imageB64, imageNote } : {}) } };
    } finally { cleanTmp(tmp); }
  },
};

// ── Voiceover ──────────────────────────────────────────────────────────────

/** The hidden timing file next to a voiceover (video.make reads it to fit scenes to lines). */
export const timingFile = (dir: string, wav: string) => join(dir, `.${wav}.json`);
export interface Timing { voice: string; lines: Line[]; total: number }

export const videoVoiceover: Tool = {
  name: 'video.voiceover', label: 'Recording a voiceover', risk: 'write',
  description: 'Speak a voiceover script with one of the user\'s voices (from voice.list). Give the script as lines, one per scene or sentence; they are spoken in order with short pauses (or at the start times you give, to match a video). Saves a WAV and subtitles in this work.',
  parameters: { type: 'object', properties: {
    voice: { type: 'string', description: 'Voice id from voice.list (or its name). Leave out to use the user\'s usual voice.' },
    lines: { type: 'array', items: { type: 'string' }, description: 'The script, one line per scene or sentence, in speaking order. Plain words only, no stage directions.' },
    starts: { type: 'array', items: { type: 'number' }, description: 'Optional: when each line should start (seconds), to match moments in a video.' },
    filename: { type: 'string', description: 'File name, e.g. voiceover.wav (default).' },
    language: { type: 'string', description: 'Language code for GPT-SoVITS voices (en, zh, ja, ko). Optional.' },
  }, required: ['lines'] },
  describe: (a) => `Record a voiceover of ${Array.isArray(a.lines) ? a.lines.length : 0} line${Array.isArray(a.lines) && a.lines.length === 1 ? '' : 's'}${a.voice ? ` with ${String(a.voice)}` : ''}`,
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Voiceovers are made in Work mode.', summary: 'Not in Work mode' };
    const t = videoTools(ctx);
    if ('error' in t) return { ok: false, text: t.error, summary: 'FFmpeg not installed' };
    const texts = (Array.isArray(a.lines) ? a.lines : []).map((s) => String(s).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 80);
    if (!texts.length) return { ok: false, text: 'Give the script as lines.', summary: 'No script' };
    const list = voicesFor(ctx);
    const v = findVoice(list, a.voice);
    if (!v) return { ok: false, text: `There is no voice "${String(a.voice ?? '')}". Call voice.list and use an id from it.`, summary: 'Voice not found' };
    if (!v.ready) return { ok: false, text: `${v.name} can't be used: ${v.why} Pick another voice from voice.list.`, summary: `${v.name} not usable` };
    if (v.model !== GSV_ID && !ctx.builtins?.engineInfo('sherpa').installed) return { ok: false, text: 'Lotus\'s voice engine is not installed. Tell the user to install it in Settings → Models.', summary: 'Voice engine not installed' };
    const tmp = tmpDir(ctx);
    try {
      const clips: { file: string; seconds: number }[] = [];
      for (let i = 0; i < texts.length; i++) {
        ctx.progress(`Speaking line ${i + 1} of ${texts.length}`);
        const wav = await speakLine(ctx, v, texts[i], typeof a.language === 'string' ? a.language : undefined);
        const f = join(tmp, `line${String(i).padStart(3, '0')}.wav`);
        writeFileSync(f, wav);
        clips.push({ file: f, seconds: wavSeconds(wav) || (await probe(t, f, ctx.signal)).duration });
      }
      const starts = Array.isArray(a.starts) ? a.starts.map((x) => (typeof x === 'number' ? x : Number(x))) : undefined;
      const { lines, total, moved } = layoutLines(texts, clips.map((c) => c.seconds), { starts });
      const name = outName(a.filename, 'voiceover.wav', ['.wav']);
      ctx.progress('Putting the lines together');
      const mixed = join(tmp, 'mix.wav');
      await runProgram(t.ffmpeg, mixArgs(clips.map((c, i) => ({ file: c.file, start: lines[i].start })), mixed, total, effectFilters(v.effects)), { signal: ctx.signal });
      writeFileSync(join(ctx.workDir, name), tagWav(new Uint8Array(readFileSync(mixed))));
      const subs = name.replace(/\.wav$/, '.srt');
      writeFileSync(join(ctx.workDir, subs), srt(lines));
      writeFileSync(timingFile(ctx.workDir, name), JSON.stringify({ voice: v.id, lines, total } satisfies Timing));
      titleOf(ctx.workDir, name, `Voiceover · ${v.name}`);
      titleOf(ctx.workDir, subs, 'Subtitles');
      return {
        ok: true,
        text: `Saved ${name} (${total.toFixed(1)} s, voice ${v.name}) and subtitles ${subs}. Lines: ${lines.map((l, i) => `${i + 1}) ${l.start.toFixed(1)}–${l.end.toFixed(1)} s`).join(', ')}.${moved ? ` ${moved} line${moved === 1 ? ' was' : 's were'} moved later so lines don't overlap; shorten them if they must hit their moments.` : ''} Next: video.make with voiceover "${name}".`,
        summary: `${total.toFixed(1)} s voiceover · ${v.name}`, data: { file: name, seconds: total, voice: v.id },
      };
    } finally { cleanTmp(tmp); }
  },
};

// ── Putting it together ────────────────────────────────────────────────────

export const videoMake: Tool = {
  name: 'video.make', label: 'Making a video', risk: 'write',
  description: 'Put a video together from scenes: pictures (shown with a slow pan or zoom) and video clips, joined with crossfades, with the voiceover from video.voiceover, optional music and subtitles. To narrate an existing video, give that video as the only scene. Saves an MP4 in this work.',
  parameters: { type: 'object', properties: {
    scenes: { type: 'array', items: { type: 'string' }, description: 'Pictures or video clips in order (file names in this work, Lotus Studio paths such as Images/…/Output 1.png, or files in the user\'s folders).' },
    durations: { type: 'array', items: { type: 'number' }, description: 'Optional seconds for each scene. Leave out to fit the scenes to the voiceover lines.' },
    voiceover: { type: 'string', description: 'The voiceover WAV from video.voiceover (optional).' },
    music: { type: 'string', description: 'Optional music file, played quietly under the voice.' },
    aspect: { type: 'string', description: 'Shape: 16:9 (default, 1280×720), 9:16 for phones, 1:1 or 4:5.', enum: ['16:9', '9:16', '1:1', '4:5'] },
    motion: { type: 'boolean', description: 'Slow pan and zoom on pictures (default true).' },
    original_sound: { type: 'string', description: 'When narrating one video: keep its sound, lower it under the voice (default) or mute it.', enum: ['keep', 'lower', 'mute'] },
    start_at: { type: 'number', description: 'When narrating one video: start this many seconds into it (optional).' },
    subtitles: { type: 'boolean', description: 'Add the voiceover lines as subtitles (default true).' },
    filename: { type: 'string', description: 'File name, e.g. launch-video.mp4 (default video.mp4).' },
  }, required: ['scenes'] },
  describe: (a) => `Make ${outName(a.filename, 'video.mp4', ['.mp4'])} from ${Array.isArray(a.scenes) ? a.scenes.length : 0} scene${Array.isArray(a.scenes) && a.scenes.length === 1 ? '' : 's'}`,
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Videos are made in Work mode.', summary: 'Not in Work mode' };
    const t = videoTools(ctx);
    if ('error' in t) return { ok: false, text: t.error, summary: 'FFmpeg not installed' };
    // Small models sometimes write "city.png | 5" for a scene with its length.
    const raw = (Array.isArray(a.scenes) ? a.scenes : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 60);
    if (!raw.length) return { ok: false, text: 'Give at least one picture or clip as scenes.', summary: 'No scenes' };
    const given: (number | undefined)[] = raw.map((s, i) => { const n = Array.isArray(a.durations) ? Number(a.durations[i]) : NaN; const m = /\|\s*(\d+(?:\.\d+)?)\s*s?\s*$/.exec(s); return n > 0 ? n : m ? Number(m[1]) : undefined; });
    const files: string[] = [];
    for (const s of raw) {
      const f = findInput(ctx, s.replace(/\|.*$/, '').trim());
      if (typeof f !== 'string') return { ok: false, text: f.error, summary: 'Scene not found' };
      files.push(f);
    }
    ctx.progress('Reading the scenes');
    const infos = await Promise.all(files.map((f) => probe(t, f, ctx.signal)));
    const bad = files.findIndex((f, i) => !infos[i].hasVideo || AUDIO_EXT.has(extname(f).toLowerCase()));
    if (bad >= 0) return { ok: false, text: `${basename(files[bad])} is not a picture or video. Sound goes in voiceover or music.`, summary: 'Not a picture or video' };
    const kinds = files.map((f, i): 'image' | 'video' => (PICTURE_EXT.has(extname(f).toLowerCase()) || infos[i].duration < 0.1 ? 'image' : 'video'));

    let voice: string | undefined, timing: Timing | null = null;
    if (a.voiceover) {
      const v = findInput(ctx, a.voiceover);
      if (typeof v !== 'string') return { ok: false, text: v.error, summary: 'Voiceover not found' };
      voice = v;
      try { timing = JSON.parse(readFileSync(timingFile(ctx.workDir, basename(v)), 'utf8')); } catch { timing = { voice: '', lines: [], total: (await probe(t, v, ctx.signal)).duration }; }
    }
    let music: string | undefined;
    if (a.music) { const m = findInput(ctx, a.music); if (typeof m !== 'string') return { ok: false, text: m.error, summary: 'Music not found' }; music = m; }

    const from = Math.max(0, Number(a.start_at) || 0);
    const narrating = files.length === 1 && kinds[0] === 'video';
    const clipLengths = infos.map((x, i) => (kinds[i] === 'video' ? Math.max(0.5, x.duration - (narrating ? from : 0)) : undefined));
    // Narrating a video: as long as the video, or the voiceover if that runs longer (the last frame holds).
    const durations = narrating && !given[0]
      ? [Math.max(clipLengths[0]!, timing?.total ?? 0)]
      : sceneDurations(files.length, { given, lines: timing?.lines, total: timing?.total, clipLengths, perPicture: 4 });
    const motion = a.motion !== false;
    const scenes: Scene[] = files.map((file, i) => ({ file, kind: kinds[i], duration: durations[i], from: narrating ? from : 0, motion: kinds[i] === 'image' && motion ? motionFor(i) : 'none' }));
    const { width, height } = sizeFor(typeof a.aspect === 'string' ? a.aspect : undefined);
    const total = durations.reduce((s, x) => s + x, 0);

    const tmp = tmpDir(ctx);
    try {
      let subtitles: string | undefined;
      if (a.subtitles !== false && timing?.lines.length) { subtitles = join(tmp, 'subs.srt'); writeFileSync(subtitles, srt(timing.lines)); }
      const name = outName(a.filename, 'video.mp4', ['.mp4', '.webm']);
      ctx.progress('Rendering');
      const r = await render(t, {
        scenes, width, height, fps: 30, fade: 0.5, voiceover: voice, music, subtitles,
        original: narrating && infos[0].hasAudio ? (a.original_sound === 'keep' || a.original_sound === 'mute' ? a.original_sound : 'lower') : 'mute',
        out: (c) => join(ctx.workDir!, name.replace(/\.(mp4|webm)$/, `.${c}`)),
      }, { signal: ctx.signal, onProgress: (done, all) => ctx.progress(`Rendering · ${Math.round(done)} of ${Math.round(all)} s`) });
      const file = basename(r.file);
      titleOf(ctx.workDir, file, `Video · ${file.replace(/\.[^.]+$/, '')}`);
      const mb = statSync(r.file).size / 1e6;
      return {
        ok: true,
        text: `Saved ${file}: ${total.toFixed(1)} s, ${width}×${height}, ${scenes.length} scene${scenes.length === 1 ? '' : 's'}${voice ? ', with voiceover' : ''}${music ? ', with music' : ''}${subtitles && r.file.endsWith('.mp4') ? ', with subtitles' : ''} (${mb.toFixed(1)} MB, ${r.encoder}). The user can play it in the Artifacts panel. Scene times: ${scenes.map((s, i) => `${i + 1}) ${basename(s.file)} ${s.duration.toFixed(1)} s`).join(', ')}.`,
        summary: `${file} · ${clock(total)} · ${width}×${height}`, data: { file, seconds: total, encoder: r.encoder },
      };
    } finally { cleanTmp(tmp); }
  },
};

// ── New footage (AI video) ─────────────────────────────────────────────────

/** The fallback the agent takes when this computer can't film: still pictures with slow moves. */
const FALLBACK = 'Fall back to pictures: make one picture per shot with image.generate and put them together with video.make (slow pans and zooms). Tell the user why in one sentence.';

/** Words for why there is no AI video here, and what to get. */
export function noVideoModel(installed: { family: keyof typeof VIDEO_FAMILIES; title: string }[], m: Parameters<typeof videoFamilyFor>[0], need: VideoNeed = 'words'): string {
  const best = videoFamilyFor(m, need);
  if (!best) return `${(videoFit('wan21-1.3b', m) as { why: string }).why} ${FALLBACK}`;
  const tooBig = installed.filter((x) => !videoFit(x.family, m).ok);
  const entry = LIBRARY.find((e) => e.video?.family === best);
  return `${tooBig.length ? `${tooBig.map((x) => x.title).join(', ')} is too big for this computer. ` : 'No AI video model is downloaded yet. '}The one for this computer is ${entry?.title ?? VIDEO_FAMILIES[best].label} (${entry?.diskGb ?? '?'} GB download) in Settings → Models → Video. ${FALLBACK}`;
}

const frameNo = (f: string) => Number(/(\d+)\.png$/i.exec(f)?.[1] ?? 0);

export const videoGenerate: Tool = {
  name: 'video.generate', label: 'Filming with AI', risk: 'write',
  description: 'Film NEW moving footage with AI on this computer (Wan video models): give what each shot shows, and Lotus makes the clips and joins them into one MP4 in this work (no sound; add a voiceover with video.make, using this file as a scene). Slow: several minutes per 2-second clip on an 8 GB card, so keep shots few and short. On bigger cards it can also bring a picture to life. If it says this computer can\'t, use pictures with video.make instead.',
  parameters: { type: 'object', properties: {
    shots: { type: 'array', items: { type: 'string' }, description: 'What each shot shows, in order: subject, action, place, camera, light, e.g. "a physiotherapist guides a patient through a slow shoulder stretch in a bright clinic, camera slowly pushes in". One clip per shot.' },
    seconds: { type: 'number', description: `Total length to aim for (default: one clip per shot, 2–5 s each depending on the card; at most ${MAX_VIDEO_SECONDS}).` },
    style: { type: 'string', description: 'Style words added to every shot so they look like one film, e.g. "warm natural light, 35mm film look".' },
    picture: { type: 'string', description: 'Optional: a picture to bring to life as the first shot (only on cards that can; otherwise it is made from the words).' },
    character: { type: 'array', items: { type: 'string' }, description: 'Optional: 1 to 3 pictures of a person, pet or mascot to keep the same in every shot (a clear picture, the face and clothes visible). Only pictures the user has the right to use.' },
    who: { type: 'string', description: 'With character: a few words for who it is, e.g. "the orange fox mascot" or "the woman in the green coat".' },
    quality: { type: 'string', enum: ['draft', 'final'], description: 'draft: a quick, smaller look (about a quarter of the time) to check the idea first; final: full quality (default). To make the final of a draft the user liked, pass the same shots and the seed the draft gave.' },
    loop: { type: 'boolean', description: 'Make each clip loop smoothly with no jump (animated loops for a site, a sticker or a background).' },
    gif: { type: 'boolean', description: 'Also save a small looping GIF next to the MP4.' },
    aspect: { type: 'string', enum: ['16:9', '9:16', '1:1'], description: 'Shape (default 16:9).' },
    filename: { type: 'string', description: 'File name, e.g. footage.mp4 (default ai-footage.mp4).' },
    seed: { type: 'number', description: 'Optional seed, to make the same footage again.' },
  }, required: ['shots'] },
  describe: (a) => `${a.quality === 'draft' ? 'Draft' : 'Film'} ${Array.isArray(a.shots) ? a.shots.length : 0} AI shot${Array.isArray(a.shots) && a.shots.length === 1 ? '' : 's'} into ${outName(a.filename, 'ai-footage.mp4', ['.mp4'])}`,
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'AI footage is made in Work mode.', summary: 'Not in Work mode' };
    const b = ctx.builtins;
    if (!b) return { ok: false, text: `Lotus's own engines aren't available here. ${FALLBACK}`, summary: 'No engines' };
    const t = videoTools(ctx);
    if ('error' in t) return { ok: false, text: t.error, summary: 'FFmpeg not installed' };
    if (!b.engineInfo('sd').installed) return { ok: false, text: `Lotus's image engine (stable-diffusion.cpp) isn't installed, and it makes the video. Tell the user to install it in Settings → Models → Video. ${FALLBACK}`, summary: 'Image engine not installed' };
    const shots = (Array.isArray(a.shots) ? a.shots : [a.shots]).map((x) => String(x ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 30);
    if (!shots.length) return { ok: false, text: 'Say what each shot shows, in shots.', summary: 'No shots' };
    // The character's pictures (0.35): found before the model is picked, since it changes which one fits.
    const charRaw = (Array.isArray(a.character) ? a.character : a.character ? [a.character] : []).slice(0, 3);
    const character: string[] = [];
    for (const c of charRaw) {
      const f = findInput(ctx, c);
      if (typeof f !== 'string') return { ok: false, text: f.error, summary: 'Character picture not found' };
      character.push(f);
    }
    const need: VideoNeed = character.length ? 'character' : a.picture ? 'picture' : 'words';
    const quality = a.quality === 'draft' ? 'draft' as const : 'final' as const;
    const m = await b.machine();
    const installed = b.videoModels();
    const model = pickVideoModel(installed, m, need);
    if (!model) return { ok: false, text: noVideoModel(installed, m, need), summary: 'No AI video on this computer' };
    const spec = VIDEO_FAMILIES[model.family];
    const plan = planVideo(model.family, m, { seconds: Number(a.seconds) || undefined, aspect: typeof a.aspect === 'string' ? a.aspect : undefined, quality });
    // Keeping a character: VACE takes the pictures as references for every clip; a model that only
    // starts from a picture starts each new shot from the first one; others can't (said in the reply).
    const takesRefs = !!character.length && !!spec.refs && (await b.videoTakesRefs?.() ?? true);
    const refs = takesRefs ? character : undefined;
    const startFrom = character.length && !takesRefs && spec.fromPicture ? character[0] : undefined;
    const who = typeof a.who === 'string' ? a.who : undefined;
    let characterNote = '';
    if (character.length && !takesRefs) {
      const better = LIBRARY.find((e) => e.video?.family === 'wan21-vace-1.3b');
      characterNote = startFrom
        ? ` ${model.title} can't take a reference picture, so each new shot started from the character's picture instead (close, but it can drift). ${better && !installed.some((x) => x.family === 'wan21-vace-1.3b') ? `${better.title} keeps characters better (${better.diskGb} GB in Settings → Models → Video).` : ''}`
        : ` ${model.title} can't keep a character from a picture, so the shots follow the words only. ${better ? `${better.title} can (${better.diskGb} GB in Settings → Models → Video${spec.refs ? '; update the image engine in Settings → Engines too' : ''}).` : ''}`;
    }
    // One clip per shot; a length longer than the shots repeats the last shot with a new take.
    const count = Math.max(shots.length, Number(a.seconds) > 0 ? plan.clips : shots.length);
    const style = typeof a.style === 'string' ? a.style : undefined;
    const shotAt = (i: number) => shots[Math.min(i, shots.length - 1)];
    const prompts = Array.from({ length: Math.min(30, count) }, (_, i) => (a.animate === true && i === 0 ? animatePrompt(shotAt(i), style) : videoPrompt(character.length ? characterPrompt(shotAt(i), who) : shotAt(i), style)));
    let picture: string | undefined;
    let pictureNote = '';
    if (a.picture) {
      const f = findInput(ctx, a.picture);
      if (typeof f !== 'string') return { ok: false, text: f.error, summary: 'Picture not found' };
      if (spec.fromPicture) picture = f;
      else pictureNote = ` ${model.title} can't start from a picture, so the first shot was made from the words (picture-to-video needs Wan 2.1 VACE 1.3B on a 6 GB card, or Wan 2.2 5B on a 12 GB card).`;
    }
    const seed0 = Number.isFinite(Number(a.seed)) && a.seed !== undefined ? Math.floor(Number(a.seed)) : Math.floor(Math.random() * 2 ** 31);
    let ladder = videoLadder(model.family, plan);
    const tmp = tmpDir(ctx);
    const clips: string[] = [];
    let shrunk: VideoAttempt | null = null;
    const started = Date.now();
    try {
      const perClip = spec.minutesPerClip * (quality === 'draft' ? 0.25 : 1);
      ctx.progress(`${quality === 'draft' ? 'Drafting' : 'Filming'} ${prompts.length} clip${prompts.length === 1 ? '' : 's'} with ${model.title}, ${aboutTime(prompts.length * perClip)}`);
      for (let i = 0; i < prompts.length; i++) {
        const done = Date.now() - started;
        const left = i ? aboutTime(((done / i) * (prompts.length - i)) / 60_000) + ' left' : aboutTime((prompts.length - i) * perClip) + ' left (a guess until the first clip is done)';
        const sameShot = i > 0 && shotAt(i) === shotAt(i - 1);
        // Picture-capable models carry on from the last frame of the shot before when it's the same shot.
        let init = i === 0 ? picture ?? startFrom : sameShot ? undefined : startFrom;
        if (sameShot && spec.fromPicture) {
          const last = join(tmp, `last${i}.png`);
          try { await runProgram(t.ffmpeg, ['-y', '-nostdin', '-v', 'error', '-sseof', '-0.2', '-i', clips[i - 1], '-frames:v', '1', '-update', '1', last], { signal: ctx.signal }); if (existsSync(last)) init = last; } catch { /* a fresh take instead */ }
        }
        const r = await b.generateVideoClip(model, ladder, { prompt: prompts[i], seed: seed0 + i, init, refs, quality, lowVram: plan.lowVram }, {
          signal: ctx.signal,
          onProgress: (step, total) => ctx.progress(`Filming clip ${i + 1} of ${prompts.length} · step ${step} of ${total} · ${left}`),
          onRetry: (why, next) => ctx.progress(`Clip ${i + 1}: the graphics card ${why}; trying again at ${next.width}×${next.height}, ${next.frames} frames`),
        });
        // Later clips start where this one succeeded instead of failing the same way first.
        const idx = ladder.findIndex((x) => x === r.attempt);
        if (idx > 0) { shrunk = r.attempt; ladder = ladder.slice(idx); }
        const clip = join(tmp, `clip${String(i).padStart(2, '0')}.avi`);
        try {
          if (r.files.length === 1) writeFileSync(clip, readFileSync(r.files[0]));
          else {
            // Older sd-cli builds write numbered PNG frames: join them first.
            const frames = [...r.files].sort((x, y) => frameNo(x) - frameNo(y));
            const fdir = join(tmp, `frames${i}`); mkdirSync(fdir, { recursive: true });
            frames.forEach((f, k) => writeFileSync(join(fdir, `f${String(k).padStart(4, '0')}.png`), readFileSync(f)));
            await runProgram(t.ffmpeg, ['-y', '-nostdin', '-v', 'error', '-framerate', String(spec.fps), '-i', join(fdir, 'f%04d.png'), '-c:v', 'mjpeg', '-q:v', '2', clip], { signal: ctx.signal });
          }
        } finally { b.cleanOutputs(r.files); }
        clips.push(clip);
      }
      ctx.progress('Joining the clips');
      const infos = await Promise.all(clips.map((c) => probe(t, c, ctx.signal)));
      const fps = spec.fps === 24 ? 24 : 16;
      // Loops (0.35): each clip is made to run on into its own start before the clips are joined.
      if (a.loop === true) {
        for (let i = 0; i < clips.length; i++) {
          const d = infos[i].duration || (plan.frames - 1) / spec.fps;
          const lf = loopFilter(d);
          ctx.progress(`Making clip ${i + 1} loop`);
          const r = await encode(t, ['-y', '-nostdin', '-v', 'error', '-i', clips[i], '-filter_complex', lf.filter, '-map', '[v]', '-an'], (c) => join(tmp, `loop${i}.${c}`), { signal: ctx.signal, quality: 'segment' });
          clips[i] = r.file; infos[i] = { ...infos[i], duration: lf.length };
        }
      }
      const scenes: Scene[] = clips.map((file, i) => ({ file, kind: 'video', duration: Math.max(0.3, infos[i].duration || (plan.frames - 1) / spec.fps), from: 0, motion: 'none' }));
      const name = outName(a.filename, a.loop === true ? 'ai-loop.mp4' : 'ai-footage.mp4', ['.mp4', '.webm']);
      const res = await render(t, { scenes, width: plan.width, height: plan.height, fps, fade: spec.fromPicture || a.loop === true ? 0 : 0.25, out: (c) => join(ctx.workDir!, name.replace(/\.(mp4|webm)$/, `.${c}`)) }, { signal: ctx.signal });
      const file = basename(res.file);
      titleOf(ctx.workDir, file, `${quality === 'draft' ? 'AI draft' : a.loop === true ? 'AI loop' : 'AI footage'} · ${file.replace(/\.[^.]+$/, '')}`);
      let gif = '';
      if (a.gif === true) {
        try {
          ctx.progress('Saving a GIF');
          const g = res.file.replace(/\.(mp4|webm)$/, '.gif');
          await runProgram(t.ffmpeg, gifArgs(res.file, g, { width: Math.min(480, plan.width), fps: 12 }), { signal: ctx.signal });
          if (existsSync(g)) { gif = basename(g); titleOf(ctx.workDir, gif, `GIF · ${gif.replace(/\.[^.]+$/, '')}`); }
        } catch (e) { if ((e as Error).name === 'AbortError') throw e; }
      }
      const total = scenes.reduce((s, x) => s + x.duration, 0);
      const minutes = (Date.now() - started) / 60_000;
      const draftNote = quality === 'draft' ? ` This is a quick draft (seed ${seed0}): tell the user so in plain words, and that small details they asked for (rain, reflections, small objects) often only appear in the full-quality take. If the user likes it, call video.generate again with the same shots, quality "final" and seed ${seed0} for the full-quality take (about ${aboutTime(prompts.length * spec.minutesPerClip).replace('about ', '')}).` : '';
      return {
        ok: true,
        text: `Saved ${file}: ${total.toFixed(1)} s of new AI footage (${clips.length} clip${clips.length === 1 ? '' : 's'}, ${plan.width}×${plan.height}, no sound${a.loop === true ? ', loops smoothly' : ''}) made with ${model.title} in ${aboutTime(minutes).replace('about ', '')}.${gif ? ` Also saved ${gif}.` : ''}${refs ? ' The character from the reference picture was kept in every shot.' : ''}${shrunk ? ` The graphics card ran short of memory, so clips were made at ${shrunk.width}×${shrunk.height}, ${shrunk.frames} frames.` : ''}${pictureNote}${characterNote}${draftNote} Use it as a scene in video.make to add the voiceover, music and subtitles.`,
        summary: `${file} · ${total.toFixed(1)} s · ${model.title}${quality === 'draft' ? ' · draft' : ''}`, data: { file, gif: gif || undefined, seconds: total, model: model.id, clips: clips.length, seed: seed0, quality },
      };
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      const made = clips.length ? ` ${clips.length} of ${prompts.length} clips were done before it stopped.` : '';
      return { ok: false, text: `${(e as Error).message}${made} ${FALLBACK}`, summary: 'AI footage failed' };
    } finally { cleanTmp(tmp); }
  },
};

// ── Bringing a picture to life (0.35) ─────────────────────────────────────

export const videoAnimate: Tool = {
  name: 'video.animate', label: 'Bringing a picture to life', risk: 'write',
  description: 'Bring one picture to life: give the picture and the motion (hair moves in the wind, steam rises, the camera slowly pushes in) and Lotus makes a short clip that starts from it, on this computer. With loop it runs on smoothly with no jump (a moving picture for a site, a sticker, a background), and gif also saves a GIF. On computers whose graphics card can\'t, it makes the picture move with a slow zoom instead and says so. Slow with AI: minutes per clip.',
  parameters: { type: 'object', properties: {
    picture: { type: 'string', description: 'The picture (a file in this work, or in Lotus Studio).' },
    motion: { type: 'string', description: 'What should move and how, e.g. "the leaves sway gently, light flickers through, camera still".' },
    seconds: { type: 'number', description: 'Length (default one clip: 2–5 s depending on the card).' },
    aspect: { type: 'string', enum: ['16:9', '9:16', '1:1'], description: 'Shape (default: the picture\'s own shape).' },
    loop: { type: 'boolean', description: 'Make it loop smoothly.' },
    gif: { type: 'boolean', description: 'Also save a small looping GIF.' },
    quality: { type: 'string', enum: ['draft', 'final'], description: 'draft: a quick small look first; final (default).' },
    style: { type: 'string', description: 'Optional style words.' },
    filename: { type: 'string', description: 'File name (default animated.mp4).' },
    seed: { type: 'number', description: 'Optional seed (pass a draft\'s seed to make its final).' },
  }, required: ['picture'] },
  describe: (a) => `Bring ${basename(String(a.picture ?? 'a picture'))} to life${a.loop ? ' as a loop' : ''}`,
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Pictures are brought to life in Work mode.', summary: 'Not in Work mode' };
    const t = videoTools(ctx);
    if ('error' in t) return { ok: false, text: t.error, summary: 'FFmpeg not installed' };
    const pic = findInput(ctx, a.picture);
    if (typeof pic !== 'string') return { ok: false, text: pic.error, summary: 'Picture not found' };
    if (!/\.(png|jpe?g|webp|bmp)$/i.test(pic)) return { ok: false, text: `${basename(pic)} isn't a picture. Give a PNG, JPG or WebP.`, summary: 'Not a picture' };
    const info = await probe(t, pic, ctx.signal).catch(() => null);
    const aspect = typeof a.aspect === 'string' ? a.aspect : info?.width && info.height ? shapeOf(info.width, info.height) : '16:9';
    const motion = String(a.motion ?? '').trim();
    const b = ctx.builtins;
    let why = '';
    if (b && b.engineInfo('sd').installed) {
      const m = await b.machine();
      const installed = b.videoModels();
      const model = pickVideoModel(installed, m, 'picture');
      if (model && VIDEO_FAMILIES[model.family].fromPicture) {
        const name = outName(a.filename, a.loop === true ? 'animated-loop.mp4' : 'animated.mp4', ['.mp4']);
        return videoGenerate.run({ shots: [motion || 'gentle natural motion'], picture: a.picture, seconds: a.seconds, aspect, loop: a.loop, gif: a.gif, quality: a.quality, style: a.style, filename: name, seed: a.seed, animate: true }, ctx);
      }
      why = model ? `${model.title} can't start from a picture.` : noVideoModel(installed, m, 'picture').replace(` ${FALLBACK}`, '');
    } else why = 'Lotus\'s image engine isn\'t installed, and it makes AI video.';
    // No AI here: the picture moves with a slow zoom in and back out, which loops by itself.
    const secs = Math.max(2, Math.min(30, Number(a.seconds) || 6));
    const { width, height } = sizeFor(aspect);
    const scenes: Scene[] = a.loop === true
      ? [{ file: pic, kind: 'image', duration: secs / 2, motion: 'in' }, { file: pic, kind: 'image', duration: secs / 2, motion: 'out' }]
      : [{ file: pic, kind: 'image', duration: secs, motion: 'in' }];
    const name = outName(a.filename, 'animated.mp4', ['.mp4', '.webm']);
    ctx.progress('Making the picture move');
    const r = await render(t, { scenes, width, height, fps: 30, fade: 0, out: (c) => join(ctx.workDir!, name.replace(/\.(mp4|webm)$/, `.${c}`)) }, { signal: ctx.signal });
    const file = basename(r.file);
    titleOf(ctx.workDir, file, `Moving picture · ${file.replace(/\.[^.]+$/, '')}`);
    let gif = '';
    if (a.gif === true) {
      const g = r.file.replace(/\.(mp4|webm)$/, '.gif');
      try { await runProgram(t.ffmpeg, gifArgs(r.file, g, { width: 480, fps: 15 }), { signal: ctx.signal }); if (existsSync(g)) gif = basename(g); } catch (e) { if ((e as Error).name === 'AbortError') throw e; }
    }
    return {
      ok: true,
      text: `Saved ${file}: ${secs} s of the picture with a slow zoom${a.loop === true ? ' in and back out, so it loops' : ''}${gif ? `, and ${gif}` : ''}. It isn't real AI motion: ${why} Tell the user this in one sentence.`,
      summary: `${file} · slow zoom (no AI video here)`, data: { file, gif: gif || undefined, seconds: secs, ai: false },
    };
  },
};

// ── Editing (0.22): captions, Shorts and a first cut, shared with the Video editor ─────────────

/** The editor's context for a Work step. */
function editCtx(ctx: ToolCtx, t: VideoTools): EditCtx {
  const b = ctx.builtins;
  const model = dictationModel(ctx);
  return { t, dir: ctx.workDir!, signal: ctx.signal, progress: (d) => ctx.progress(d), transcribe: model && b ? (wav, o) => b.transcribe(model, wav, { language: o.language, signal: o.signal, warm: true }) : undefined };
}

/** Brings a file the model named into the work folder's view (the editor works on files in it). */
function inWork(ctx: ToolCtx, raw: unknown): string | { error: string } {
  const f = findInput(ctx, raw);
  if (typeof f !== 'string') return f;
  if (dirname(f) === ctx.workDir) return basename(f);
  const name = basename(f);
  if (!existsSync(join(ctx.workDir!, name))) writeFileSync(join(ctx.workDir!, name), readFileSync(f));
  return name;
}

const shapeOf = (w: number, h: number) => (h > w * 1.1 ? '9:16' : w > h * 1.1 ? '16:9' : '1:1');

export const videoSubtitles: Tool = {
  name: 'video.subtitles', label: 'Writing captions', risk: 'write',
  description: 'Write captions (subtitles) for a video from what is said in it, with real times (Whisper). Saves an .srt file, and with burn true also a copy of the video with the captions drawn on in a look: clean, bold (Shorts), boxed or big.',
  parameters: { type: 'object', properties: {
    file: { type: 'string', description: 'The video.' },
    burn: { type: 'boolean', description: 'Also make a copy with the captions drawn on (default true).' },
    style: { type: 'string', enum: ['clean', 'bold', 'boxed', 'big'], description: 'How they look (default clean; bold for Shorts).' },
    language: { type: 'string', description: 'Language code (en, pt…); leave out to let Whisper tell.' },
  }, required: ['file'] },
  describe: (a) => `Write captions for ${basename(String(a.file))}`,
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Captions are made in Work mode.', summary: 'Not in Work mode' };
    const t = videoTools(ctx);
    if ('error' in t) return { ok: false, text: t.error, summary: 'FFmpeg not installed' };
    const c = editCtx(ctx, t);
    if (!c.transcribe) return { ok: false, text: 'Captions need a dictation model (Whisper). Tell the user to download one in Settings → Models → Dictation.', summary: 'No Whisper' };
    const file = inWork(ctx, a.file);
    if (typeof file !== 'string') return { ok: false, text: file.error, summary: 'File not found' };
    const m = await readMedia(c, file);
    if (!m.hasAudio) return { ok: false, text: `${file} has no sound, so there is nothing to caption.`, summary: 'No sound' };
    const cues = await captionsFor(c, file, { language: typeof a.language === 'string' ? a.language : undefined });
    if (!cues.length) return { ok: false, text: `No speech was heard in ${file}.`, summary: 'No speech' };
    const st = (typeof a.style === 'string' && a.style in CAPTION_STYLES ? a.style : 'clean') as CaptionStyle;
    const base = file.replace(/\.[^.]+$/, '');
    const srtName = `${freeName(ctx.workDir, `${base}-captions`, 'srt')}.srt`;
    writeFileSync(join(ctx.workDir, srtName), cuesToSrt(cues, 'clean'));
    titleOf(ctx.workDir, srtName, `Captions · ${file}`);
    let made = '';
    if (a.burn !== false && m.kind === 'video') {
      const r = await exportTimeline(c, { clips: [{ file, from: 0, to: m.duration }], aspect: shapeOf(m.width, m.height), fit: 'fit', fade: 0, captions: cues, captionStyle: st, burn: true, filename: freeName(ctx.workDir, `${base}-captioned`) }, new Map([[file, { kind: m.kind, hasAudio: m.hasAudio }]]));
      titleOf(ctx.workDir, r.file, `Captioned · ${file}`);
      made = r.captions === 'burned' ? ` and ${r.file} with them drawn on (${CAPTION_STYLES[st].label})` : ` and ${r.file} (the captions are attached, not drawn on: this FFmpeg can't draw text)`;
    }
    return { ok: true, text: `Saved ${srtName} (${cues.length} captions)${made}. First lines: ${cues.slice(0, 3).map((x) => `[${clock(x.start)}] ${x.text}`).join(' ')}`, summary: `${cues.length} captions`, data: { file: srtName, cues: cues.length } };
  },
};

export const videoShorts: Tool = {
  name: 'video.shorts', label: 'Making Shorts', risk: 'write',
  description: 'Cut a long video into Shorts (9:16 clips for YouTube Shorts, Reels, TikTok): Lotus finds the best moments (where people talk, where things happen), makes each one tall with a blurred background and bold captions. Give starts/ends to choose the moments yourself.',
  parameters: { type: 'object', properties: {
    file: { type: 'string', description: 'The long video.' },
    count: { type: 'integer', description: 'How many Shorts (1–10, default 3).' },
    seconds: { type: 'number', description: 'About how long each is (default 30).' },
    moments: { type: 'array', items: { type: 'object' }, description: 'Optional: the moments to use, each { start, end, title } in seconds, instead of letting Lotus find them.' },
    captions: { type: 'boolean', description: 'Draw captions on (default true, needs Whisper).' },
    style: { type: 'string', enum: ['clean', 'bold', 'boxed', 'big'], description: 'Caption look (default bold).' },
  }, required: ['file'] },
  describe: (a) => `Make Shorts from ${basename(String(a.file))}`,
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Shorts are made in Work mode.', summary: 'Not in Work mode' };
    const t = videoTools(ctx);
    if ('error' in t) return { ok: false, text: t.error, summary: 'FFmpeg not installed' };
    const c = editCtx(ctx, t);
    const file = inWork(ctx, a.file);
    if (typeof file !== 'string') return { ok: false, text: file.error, summary: 'File not found' };
    let moments = (Array.isArray(a.moments) ? a.moments : []) as { start: number; end: number; title?: string }[];
    moments = moments.map((m) => ({ start: Number(m.start), end: Number(m.end), title: m.title })).filter((m) => Number.isFinite(m.start) && m.end - m.start > 2);
    if (!moments.length) {
      const found = await runOp(c, 'shorts.find', { file, count: a.count, seconds: a.seconds }) as { moments: { start: number; end: number; text: string }[] };
      moments = found.moments;
    }
    const r = await runOp(c, 'shorts.make', { file, moments, captions: a.captions, style: a.style ?? 'bold' }) as { files: { file: string; seconds: number; captions: string }[] };
    for (const f of r.files) titleOf(ctx.workDir, f.file, `Short · ${f.file.replace(/\.[^.]+$/, '')}`);
    return { ok: true, text: `Made ${r.files.length} Short${r.files.length === 1 ? '' : 's'}: ${r.files.map((f, i) => `${f.file} (${clock(moments[i].start)}–${clock(moments[i].end)}, ${f.seconds.toFixed(0)} s${f.captions === 'burned' ? ', captions' : ''})`).join('; ')}.${c.transcribe ? '' : ' No captions: no dictation model (Whisper) is downloaded.'}`, summary: `${r.files.length} Short${r.files.length === 1 ? '' : 's'}`, data: { files: r.files.map((f) => f.file) } };
  },
};

export const videoAutoEdit: Tool = {
  name: 'video.autoedit', label: 'Editing the footage', risk: 'write',
  description: 'Edit footage automatically into one video: "highlights" keeps the best few seconds of each shot (a reel of everything), "tighten" keeps a talking video whole but cuts out the pauses. Optional voiceover, music and aspect.',
  parameters: { type: 'object', properties: {
    files: { type: 'array', items: { type: 'string' }, description: 'The videos and pictures, in order.' },
    mode: { type: 'string', enum: ['highlights', 'tighten'], description: 'highlights (default) or tighten.' },
    seconds: { type: 'number', description: 'Highlights: about how long (default: up to 60 s).' },
    aspect: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:5'], description: 'Shape (default from the first video).' },
    voiceover: { type: 'string', description: 'Optional voiceover WAV from video.voiceover.' },
    music: { type: 'string', description: 'Optional music file.' },
    filename: { type: 'string', description: 'File name (default edit.mp4).' },
  }, required: ['files'] },
  describe: (a) => `Edit ${Array.isArray(a.files) ? a.files.length : 0} file${Array.isArray(a.files) && a.files.length === 1 ? '' : 's'} into one video`,
  async run(a, ctx) {
    if (!ctx.workDir) return { ok: false, text: 'Videos are edited in Work mode.', summary: 'Not in Work mode' };
    const t = videoTools(ctx);
    if ('error' in t) return { ok: false, text: t.error, summary: 'FFmpeg not installed' };
    const c = editCtx(ctx, t);
    const names: string[] = [];
    for (const f of (Array.isArray(a.files) ? a.files : [a.files]).slice(0, 60)) { const n = inWork(ctx, f); if (typeof n !== 'string') return { ok: false, text: n.error, summary: 'File not found' }; names.push(n); }
    const plan = await runOp(c, 'autoedit', { files: names, mode: a.mode, seconds: a.seconds }) as { clips: { file: string; from: number; to: number }[]; saved: number };
    if (!plan.clips.length) return { ok: false, text: 'There was nothing to keep in that footage.', summary: 'Nothing to keep' };
    const media = await Promise.all([...new Set(plan.clips.map((x) => x.file))].map((f) => readMedia(c, f)));
    const first = media.find((m) => m.kind === 'video') ?? media[0];
    const opt = (v: unknown) => { if (!v) return undefined; const n = inWork(ctx, v); if (typeof n !== 'string') throw new Error(n.error); return n; };
    const r = await exportTimeline(c, { clips: plan.clips, aspect: typeof a.aspect === 'string' ? a.aspect : shapeOf(first.width, first.height), fit: 'fit', fade: a.mode === 'tighten' ? 0 : 0.3, voiceover: opt(a.voiceover), music: opt(a.music), filename: freeName(ctx.workDir, outName(a.filename, 'edit.mp4', ['.mp4']).replace(/\.mp4$/, '')) }, new Map(media.map((m) => [m.file, { kind: m.kind, hasAudio: m.hasAudio }])));
    titleOf(ctx.workDir, r.file, `Edit · ${r.file.replace(/\.[^.]+$/, '')}`);
    return { ok: true, text: `Saved ${r.file}: ${clock(r.seconds)} from ${plan.clips.length} piece${plan.clips.length === 1 ? '' : 's'}${a.mode === 'tighten' ? `, ${Math.round(plan.saved)} s of pauses taken out` : ''}.`, summary: `${r.file} · ${clock(r.seconds)}`, data: { file: r.file, seconds: r.seconds } };
  },
};

export const VIDEO_TOOLS: Tool[] = [voiceList, videoInspect, videoVoiceover, videoGenerate, videoAnimate, videoMake, videoSubtitles, videoShorts, videoAutoEdit];
