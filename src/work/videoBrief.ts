// The Video page (0.21) turns its form into a request for Work mode, which runs the video tools.
// Pure (tested in core/test/video.test.ts): the words sent are exactly what the form says.

export type VideoMode = 'narrate' | 'pictures' | 'idea' | 'animate';
export type VideoShape = '16:9' | '9:16' | '1:1';

export interface VideoBrief {
  mode: VideoMode;
  /** File names already in the job's folder (the user's video or pictures). */
  files: string[];
  /** What the user wants it to say or be about. */
  brief: string;
  /** A voice the user chose (id from the voice list), or none to let Lotus pick. */
  voice?: { id: string; name: string } | null;
  shape: VideoShape;
  /** Length for pictures and ideas. */
  seconds?: number;
  /** Narrating: the video's own sound. */
  original?: 'lower' | 'mute' | 'keep';
  /**
   * Pictures and ideas: 'stills' moves pictures with slow pans and zooms (quick); 'ai' films new
   * footage with video.generate (slow: minutes per second of video). From pictures, 'ai' brings
   * each picture to life (only offered on cards whose model can).
   */
  footage?: 'stills' | 'ai';
  /** (0.35) AI footage: a picture (file name in the job) of a person or mascot to keep the same in every shot, and who it is. */
  character?: string;
  who?: string;
  /** (0.35) AI footage: a quick draft first, or the full quality. */
  quality?: 'draft' | 'final';
  /** (0.35) Bringing a picture to life: loop smoothly, and also save a GIF. */
  loop?: boolean;
  gif?: boolean;
  /**
   * (0.43) The script, one scene each, when it was already planned (in Chat, or typed on the Video
   * page): what the voice says, and what the scene shows. Lotus uses them as they are.
   */
  scenes?: Scene[];
}

/** (0.43) One planned scene: the words the voice says, and (optional) what the picture shows. */
export interface Scene { say: string; show?: string }

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const tidy = (t: string, n: number) => t.replace(/^\s*(?:[-*•]|\d+[.)]|scene\s*\d+\s*[:.-])\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, n);

/** (0.43) Planned scenes, cleaned: strings or {say, show}; no numbering or bullets, no empty ones, at most 30. */
export function cleanScenes(list: unknown): Scene[] {
  if (!Array.isArray(list)) return [];
  const out: Scene[] = [];
  for (const x of list) {
    const o = x && typeof x === 'object' ? x as Record<string, unknown> : null;
    const say = tidy(o ? str(o.say ?? o.line ?? o.voice ?? o.voiceover ?? o.narration ?? o.text) : str(x), 300);
    const show = o ? tidy(str(o.show ?? o.shot ?? o.visual ?? o.picture ?? o.scene), 400) : '';
    if (say || show) out.push(show ? { say, show } : { say });
    if (out.length >= 30) break;
  }
  return out;
}

const voiceStep = (v: VideoBrief['voice']) => (v ? `Use the voice ${v.id} (${v.name}); I chose it.` : 'Call voice.list and pick the best voice for this (language first, then tone); tell me which one and why.');

const sceneList = (l: Scene[], indent = '') => l.map((x, i) => `${indent}${i + 1}. ${x.say ? `Voice: "${x.say}"` : 'No words'}${x.show ? ` Shows: ${x.show}` : ''}`).join('\n');

export function videoRequest(b: VideoBrief): string {
  const about = b.brief.trim();
  const list = b.files.map((f) => `"${f}"`).join(', ');
  if (b.mode === 'narrate') {
    const sound = { keep: 'keep its own sound as it is', mute: 'mute its own sound', lower: 'lower its own sound under the voice' }[b.original ?? 'lower'];
    return [
      `Add a voiceover to my video ${list}.${about ? ` What I want: ${about}` : ''}`,
      'Steps: 1) video.inspect the video and describe what happens, with times. 2) Write a script that fits those moments (about 2.5 words per second) and save it as script.md. 3) '
        + voiceStep(b.voice)
        + ` 4) video.voiceover with the lines and their start times. 5) video.make with the video as the only scene, the voiceover, and original_sound "${b.original ?? 'lower'}" (${sound}).`,
      'Tell me the file name and what the voice says when.',
    ].join('\n');
  }
  if (b.mode === 'animate') {
    const opts = [`aspect "${b.shape}"`, b.loop ? 'loop true' : '', b.gif ? 'gif true' : '', b.quality === 'draft' ? 'quality "draft"' : '', b.seconds ? `seconds ${b.seconds}` : ''].filter(Boolean).join(', ');
    return [
      `Bring my picture ${list} to life.${about ? ` How it should move: ${about}` : ''}`,
      `Call video.animate once with the picture, the motion${about ? '' : ' (pick a gentle motion that suits the picture: look at it with video.inspect first)'}, ${opts}.`,
      'Tell me the file name and whether it used real AI motion or a slow zoom (and why).',
    ].join('\n');
  }
  const secs = b.seconds ?? 30;
  const planned = cleanScenes(b.scenes);
  const lines = planned.length || Math.max(3, Math.round(secs / 5));
  const ai = b.footage === 'ai';
  const keep = b.character ? ` Keep the same character in every shot: pass character ["${b.character}"]${b.who?.trim() ? ` and who "${b.who.trim()}"` : ''} on every call, and write each shot about them.` : '';
  const draft = b.quality === 'draft' ? ' Make it as a quick draft first (quality "draft" on every call) and tell me the seeds, so I can ask for the final later.' : '';
  const film = (from: string) => `For each line, call video.generate once with one shot that shows it (${from}subject, action, place, camera move, light), seconds about that line's length from the voiceover, the same style words every time, aspect "${b.shape}" and filename shot1.mp4, shot2.mp4 and so on.${keep}${draft} This is slow (minutes per clip): say in one line about how long it will take, then carry on without waiting (I already agreed). If video.generate says this computer can't, use pictures with slow moves instead and tell me why.`;
  const pics = b.mode === 'pictures'
    ? ai
      ? `Look at each of my pictures ${list} with video.inspect, then bring them to life in order. ${film('picture set to that picture; ')}`
      : `Use my pictures ${list} as the scenes, in this order (look at each with video.inspect first so the script matches it).`
    : ai
      ? film('')
      : `Make one picture per line with image.generate, aspect ${b.shape}, with the same style words in every prompt so the scenes look like one film.`;
  const scenes = ai ? 'the shot files in order as the scenes' : 'the scenes';
  return [
    `Make a ${secs}-second narrated video, shape ${b.shape}${ai ? ', with new footage filmed by AI' : ''}.${about ? ` It is about: ${about}` : ''}`,
    `Steps: 1) ${planned.length
      ? `I already planned the ${lines} scenes: use their words as the script, as they are, one line per scene, and save them as script.md. Make each scene show what I wrote for it.\n${sceneList(planned, '   ')}\n`
      : `Write a script of about ${lines} short lines (one per scene, about 2.5 words per second) and save it as script.md. `}2) ${voiceStep(b.voice)} 3) video.voiceover with the lines. 4) ${pics} 5) video.make with ${scenes}, voiceover "voiceover.wav" and aspect "${b.shape}".`,
    'Tell me the file name, the voice and what each scene shows.',
  ].join('\n');
}

/**
 * 0.38 (critique #7): what the user sees as their own message in Work. The recipe above goes to the
 * model; the person sees their idea and the choices they made in the form, in their words.
 */
export function videoSummary(b: VideoBrief): string {
  const about = b.brief.trim();
  const files = b.files.length ? b.files.join(', ') : '';
  const shape = { '16:9': 'wide (16:9)', '9:16': 'tall (9:16)', '1:1': 'square (1:1)' }[b.shape];
  const voice = b.voice ? `Voice: ${b.voice.name}.` : 'Voice: Lotus picks one.';
  if (b.mode === 'narrate') {
    const sound = { keep: 'keep its sound', mute: 'mute its sound', lower: 'lower its sound under the voice' }[b.original ?? 'lower'];
    return [`Add a voiceover to ${files || 'my video'}.`, about, `${voice} Original video: ${sound}.`].filter(Boolean).join('\n');
  }
  if (b.mode === 'animate') {
    const extras = [b.loop ? 'loops smoothly' : '', b.gif ? 'also as a GIF' : '', b.quality === 'draft' ? 'quick draft' : ''].filter(Boolean).join(', ');
    return [`Bring ${files || 'my picture'} to life.`, about, `${shape}${b.seconds ? `, ${b.seconds} seconds` : ''}${extras ? `, ${extras}` : ''}.`].filter(Boolean).join('\n');
  }
  const how = b.footage === 'ai'
    ? `Filmed by AI${b.quality === 'draft' ? ' (quick draft first)' : ''}${b.character ? `, with ${b.who?.trim() || 'the same character'} in every shot` : ''}`
    : b.mode === 'pictures' ? `From my pictures${files ? ` (${files})` : ''}` : 'With a picture for each scene';
  const planned = cleanScenes(b.scenes);
  const script = planned.length ? `The plan, ${planned.length} scene${planned.length === 1 ? '' : 's'}:\n${sceneList(planned)}` : '';
  return [`Make a ${b.seconds ?? 30}-second narrated video, ${shape}.`, about, `${how}. ${voice}`, script].filter(Boolean).join('\n');
}
