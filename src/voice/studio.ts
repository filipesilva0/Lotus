// Voice studio with Lotus's own voice engine (0.8.2): everything Voicebox did, without Voicebox.
//   voices   built-in speakers (Kokoro, Piper) and your own voices: a cloning model (PocketTTS,
//            ZipVoice) plus a reference recording kept in Lotus Studio, or a built-in speaker you
//            saved with your own settings and effects
//   effects  applied after speaking, in the window (Web Audio), with presets for a low start
//   stories  a script ("Ana: Hello") turned into clips on tracks, played and exported as one file
// Pure (no DOM, no kv): shared by the Voice page, the island/notices and Claude/handover/verification/s18-tests.ts.

// ── Voices ─────────────────────────────────────────────────────────────────

/** A downloaded voice model as the core lists it (lib/builtins.ts). */
export interface VoiceModel { id: string; title: string; entryId?: string; speakers: { id: number; name: string }[]; clones: boolean; needsReferenceText: boolean }

/** A voice you made: a cloning model + a recording, or a built-in speaker with your own settings. */
export interface MyVoice {
  id: string;
  name: string;
  /** Installed voice model id. */
  model: string;
  speaker?: number;
  /** Media path of the reference recording (cloning models). */
  reference?: string;
  /** Words spoken in the reference recording (ZipVoice needs them; Lotus fills them in with Whisper). */
  referenceText?: string;
  /** Quality steps for cloning models (more = slower, cleaner). */
  steps?: number;
  speed?: number;
  effects?: Effects;
  notes?: string;
  created: number;
  /** When the maker ticked VOICE_CONSENT for its recording (0.17.0). Missing on voices made before. */
  consentAt?: number;
  /** 0.32: how it speaks by default (mood, amount, energy). */
  delivery?: { mood: string; amount?: number; energy?: number };
  /** 0.32: its way of talking on calls (a persona for the chat model). */
  personality?: string;
  /** 0.32: the language a copied voice speaks in (GPT-SoVITS can speak five); missing = the text's own. */
  language?: string;
  /** 0.32: made from a description ("warm older man, slow"). */
  design?: string;
}

/**
 * The promise asked for before Lotus copies a voice from a recording (0.17.0): new voices, a replaced
 * recording, and Voicebox samples. Lotus ships no voices of real people and doesn't share copied voices.
 */
export const VOICE_CONSENT = 'This is my voice, or I have the speaker’s permission to copy it.';
export const VOICE_CONSENT_NOTE = 'Only copy voices you have the right to use. Don’t copy a famous or public person, and don’t use a copied voice to pretend to be someone.';
/** A voice from a recording can be made only after the promise is ticked. */
export const canCloneVoice = (o: { hasSample: boolean; consent: boolean }): boolean => o.hasSample && o.consent;

/** One entry in the voice picker. `id` is `preset:<model>:<speaker>` or a MyVoice id. */
export interface VoiceOption { id: string; name: string; detail: string; mine: boolean; ready: boolean; model: string; speaker: number; reference?: string; referenceText?: string; steps?: number; speed?: number; effects?: Partial<Effects>; why?: string; delivery?: MyVoice['delivery']; personality?: string; language?: string }

/** Kokoro voice ids ("af_heart") → "Heart · US English, female". */
export const speakerLabel = (n: string) => { const m = /^([ab])([fm])_(\w+)$/.exec(n); return m ? `${m[3][0].toUpperCase()}${m[3].slice(1)} · ${m[1] === 'a' ? 'US' : 'UK'} English, ${m[2] === 'f' ? 'female' : 'male'}` : n; };

/**
 * A built-in voice model's title split into the voice's name and its engine (0.20). Library titles put the
 * engine first ("Piper · Alba (British English)") while Kokoro voices put it in the subtitle, so the same
 * list read two ways. Every voice is now "Alba · British English" with the engine underneath.
 */
export function voiceLabel(title: string): { name: string; engine: string } {
  const m = /^(Piper|Kokoro|Kitten|Matcha)\s*·\s*(.+?)\s*(?:\((.+)\))?$/.exec(title.trim());
  if (m) return { name: m[3] ? `${m[2]} · ${m[3]}` : m[2], engine: m[1] };
  const c = /^(.+?)\s*\((.+)\)$/.exec(title.trim());
  return c ? { name: c[1], engine: c[1] } : { name: title, engine: title };
}
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Every voice you can speak with right now: yours first, then each built-in speaker. */
export function voiceOptions(models: VoiceModel[], mine: MyVoice[], o: { proLocked?: boolean } = {}): VoiceOption[] {
  const byId = new Map(models.map((m) => [m.id, m]));
  const own = mine.map((v): VoiceOption => {
    const m = byId.get(v.model);
    // 0.18.0: cloned voices are Lotus Pro. When Pro is locked they're kept but can't speak, so calls and
    // read-aloud fall back to a built-in voice (pickVoice). Built-in speakers saved with your settings stay free.
    const why = !m ? 'Its voice model isn’t downloaded.' : m.clones && o.proLocked ? 'Cloned voices are part of Lotus Pro.' : m.clones && !v.reference ? 'It has no recording yet.' : m.needsReferenceText && !v.referenceText?.trim() ? 'Add the words spoken in its recording.' : undefined;
    // Names saved from an old library title keep the engine in front ("Piper · Tugão"); show just the voice.
    return { id: v.id, name: v.name.replace(/^(Piper|Kokoro)\s*·\s*/, ''), detail: m ? `Your voice · ${voiceLabel(m.title).engine}` : 'Your voice', mine: true, ready: !why, why,
      model: v.model, speaker: v.speaker ?? 0, reference: v.reference, referenceText: v.referenceText, steps: v.steps, speed: v.speed, effects: v.effects, delivery: v.delivery, personality: v.personality, language: v.language };
  });
  // 0.44: a cloning model with voices of its own (ZONOS3-Mini) lists those too.
  const presets = models.filter((m) => !m.clones || m.speakers.length > 0).flatMap((m) => (m.speakers.length ? m.speakers : [{ id: 0, name: m.title }]).map((s): VoiceOption => {
    const l = voiceLabel(m.title);
    return { id: `preset:${m.id}:${s.id}`, name: m.speakers.length > 1 ? speakerLabel(s.name) : l.name, detail: l.engine, mine: false, ready: true, model: m.id, speaker: s.id };
  }));
  // A built-in speaker you saved under its own name shows once, as yours (it listed twice before).
  const shadowed = (p: VoiceOption) => mine.some((v) => v.model === p.model && (v.speaker ?? 0) === p.speaker
    && norm(v.name).split(' ').includes(norm(p.name.split(' · ')[0])));
  return [...own, ...presets.filter((p) => !shadowed(p))];
}

/** The option to use: the chosen one if it still exists and works, else the first that works. */
export function pickVoice(options: VoiceOption[], chosen: string | null | undefined): VoiceOption | null {
  return options.find((o) => o.id === chosen && o.ready) ?? options.find((o) => o.ready) ?? null;
}

/** Short lines people can read aloud for a clone: varied sounds, about 8–12 seconds. */
export const READING_SCRIPTS = [
  'The quick brown fox jumps over the lazy dog, while a gentle breeze carries the smell of fresh bread across the quiet village square.',
  'On Sunday mornings I like to walk by the river, drink a warm coffee and listen to the birds before the city wakes up.',
  'Please remember to bring your notebook, a pencil and a bottle of water; we will start exactly at nine o’clock.',
];

// ── Effects ────────────────────────────────────────────────────────────────

export interface Effects {
  /** Loudness change in dB (−12…+12). */
  volume: number;
  /** Low shelf at 200 Hz in dB (−12…+12): warmth. */
  bass: number;
  /** High shelf at 4 kHz in dB (−12…+12): clarity. */
  treble: number;
  /** Tape-style pitch in semitones (−6…+6). Also changes the pace, like a tape. */
  pitch: number;
  /** Room size 0…1 (reverb). */
  room: number;
  /** Echo amount 0…1. */
  echo: number;
  /** Narrow band like a phone or radio; 0.32 adds a megaphone and the next room. */
  band: 'off' | 'phone' | 'radio' | 'megaphone' | 'wall';
  /** Robot voice amount 0…1 (ring modulation). */
  robot: number;
  /** Fade in / out in seconds. */
  fadeIn: number;
  fadeOut: number;
  /** Bring the loudest point to −1 dB. */
  normalize: boolean;
  // 0.32: more effects.
  /** Even out loud and quiet parts 0…1 (a compressor). */
  compress: number;
  /** Warm overdrive, a rough edge 0…1. */
  drive: number;
  /** Doubled voice, a little detuned 0…1 (chorus). */
  chorus: number;
  /** Breath: soft noise that follows the voice 0…1 (whispers). */
  air: number;
  /** A shaky voice 0…1 (tremolo and vibrato). */
  tremble: number;
}

export const NO_EFFECTS: Effects = { volume: 0, bass: 0, treble: 0, pitch: 0, room: 0, echo: 0, band: 'off', robot: 0, fadeIn: 0, fadeOut: 0, normalize: false, compress: 0, drive: 0, chorus: 0, air: 0, tremble: 0 };

export const EFFECT_PRESETS: { id: string; label: string; fx: Partial<Effects> }[] = [
  { id: 'none', label: 'Natural', fx: {} },
  { id: 'narrator', label: 'Warm Narrator', fx: { bass: 4, treble: 2, room: 0.15, normalize: true } },
  { id: 'podcast', label: 'Podcast', fx: { bass: 2, treble: 3, normalize: true } },
  { id: 'phone', label: 'Phone Call', fx: { band: 'phone', volume: -2 } },
  { id: 'radio', label: 'Old Radio', fx: { band: 'radio', room: 0.1 } },
  { id: 'hall', label: 'Big Hall', fx: { room: 0.7, echo: 0.15 } },
  { id: 'cave', label: 'Cave Echo', fx: { room: 0.4, echo: 0.5 } },
  { id: 'deep', label: 'Deep Voice', fx: { pitch: -3, bass: 3 } },
  { id: 'chipmunk', label: 'Chipmunk', fx: { pitch: 5 } },
  { id: 'robot', label: 'Robot', fx: { robot: 0.7, treble: 2 } },
  // 0.32
  { id: 'audiobook', label: 'Audiobook', fx: { bass: 2, treble: 1, compress: 0.5, normalize: true } },
  { id: 'megaphone', label: 'Megaphone', fx: { band: 'megaphone', volume: -1, drive: 0.2 } },
  { id: 'wall', label: 'Next Room', fx: { band: 'wall', room: 0.3, volume: -3 } },
  { id: 'stadium', label: 'Stadium', fx: { room: 0.9, echo: 0.35, compress: 0.4 } },
  { id: 'ghost', label: 'Ghost', fx: { chorus: 0.6, room: 0.6, air: 0.3, pitch: -1 } },
  { id: 'monster', label: 'Monster', fx: { pitch: -5, drive: 0.4, bass: 5 } },
  { id: 'nervous', label: 'Nervous', fx: { tremble: 0.6, pitch: 1 } },
];

export const withEffects = (fx?: Partial<Effects> | null): Effects => ({ ...NO_EFFECTS, ...(fx ?? {}) });
/**
 * Effects picked on the Speak page added to a voice's own effects (0.21.1). The Speak page's effects are
 * always a full set, so spreading them over the voice's used to put every setting back to "off": a
 * voice's own effects did nothing there. Now only the settings you changed on the Speak page win.
 */
export const addEffects = (base?: Partial<Effects> | null, extra?: Partial<Effects> | null): Effects => {
  const b = withEffects(base), x = withEffects(extra);
  const out = { ...b } as Record<keyof Effects, Effects[keyof Effects]>;
  for (const k of Object.keys(NO_EFFECTS) as (keyof Effects)[]) if (x[k] !== NO_EFFECTS[k]) out[k] = x[k];
  return out as Effects;
};
/**
 * The effects a voice call uses (0.21.1): the voice's and the Speak page's, without Echo and fades. A call
 * is spoken a sentence at a time, so an echo repeated each word a moment later and fades dipped every
 * sentence; Echo also sounded like you talking over Lotus and cut it off.
 */
export const callEffects = (fx: Partial<Effects>): Effects => ({ ...withEffects(fx), echo: 0, fadeIn: 0, fadeOut: 0 });
/** True when rendering would change nothing (skip the extra pass). */
export const effectsNeutral = (fx?: Partial<Effects> | null): boolean => { const e = withEffects(fx); return (Object.keys(NO_EFFECTS) as (keyof Effects)[]).every((k) => e[k] === NO_EFFECTS[k]); };
/** Which preset these settings match, if any. */
export const presetOf = (fx?: Partial<Effects> | null): string | null => { const e = withEffects(fx); return EFFECT_PRESETS.find((p) => (Object.keys(NO_EFFECTS) as (keyof Effects)[]).every((k) => withEffects(p.fx)[k] === e[k]))?.id ?? null; };
/** Playback rate for a tape pitch shift of `semi` semitones. */
export const pitchRate = (semi: number) => Math.pow(2, Math.max(-12, Math.min(12, semi)) / 12);
/** Seconds the effects add after the speech ends (reverb and echo tails). */
export const effectTail = (fx: Effects) => (fx.room > 0 ? 0.4 + fx.room * 2.6 : 0) + (fx.echo > 0 ? 0.3 + fx.echo * 2 : 0);

// ── Stories ────────────────────────────────────────────────────────────────

export interface StoryItem {
  id: string;
  /** Who says it (a voice option id), and what. */
  voice: string;
  text: string;
  /** The spoken clip (media path) once made. */
  clip?: string;
  /** Clip length in seconds once made. */
  duration?: number;
  /** Track 0…3 (lines on different tracks can overlap). */
  track: number;
  /** Start time in seconds; null = right after the previous line (plus the story's gap). */
  start: number | null;
  /** Volume 0…2. */
  gain: number;
  /** Speaking speed for voices that have one (0.5…2; missing = 1). */
  speed?: number;
}

/** 0.32: a music track under the voices (a file in Lotus Studio), repeated to the end, quieter under speech. */
export interface StoryMusic { path: string; name: string; gain: number; duck: boolean; loop: boolean }
export interface Story { id: string; name: string; items: StoryItem[]; gap: number; created: number; updated: number; music?: StoryMusic }

/**
 * Reads a script: one line per sentence, "Name: what they say" picks the speaker. Lines without a
 * name keep the previous speaker. Blank lines are skipped. Names are matched to `cast` (name →
 * voice option id) case-insensitively; unknown names get `fallback`.
 */
export function parseScript(script: string, cast: Record<string, string>, fallback: string, by: 'line' | 'paragraph' = 'line'): { speaker: string; voice: string; text: string }[] {
  const lc = Object.fromEntries(Object.entries(cast).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const out: { speaker: string; voice: string; text: string }[] = [];
  let speaker = '';
  for (const raw of by === 'paragraph' ? paragraphs(script) : script.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // "Name: text" — but not a link ("See https://…").
    const m = /^([^:\n]{1,32}):(?!\/\/)\s*([\s\S]+)$/.exec(line);
    if (m) { speaker = m[1].trim(); out.push({ speaker, voice: lc[speaker.toLowerCase()] ?? fallback, text: m[2].trim() }); }
    else out.push({ speaker, voice: lc[speaker.toLowerCase()] ?? fallback, text: line });
  }
  return out;
}

/**
 * A whole text cut into paragraphs (Stories, "Whole Text"): blank lines separate paragraphs; a text
 * with no blank lines has one paragraph per line. Line breaks inside a paragraph become spaces.
 */
export function paragraphs(text: string): string[] {
  const t = text.replace(/\r\n?/g, '\n').trim();
  if (!t) return [];
  const blocks = /\n[ \t]*\n/.test(t) ? t.split(/\n[ \t]*\n+/) : t.split('\n');
  return blocks.map((b) => b.replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
}

/** The speaker names in a script, in order of appearance. */
export const scriptSpeakers = (script: string, by: 'line' | 'paragraph' = 'line'): string[] => [...new Set(parseScript(script, {}, '', by).map((l) => l.speaker).filter(Boolean))];

/** Where each line plays: explicit starts stay, the rest follow the previous line on any track. */
export function layoutStory(s: Pick<Story, 'items' | 'gap'>): { id: string; start: number; end: number; track: number }[] {
  let cursor = 0;
  return s.items.map((it) => {
    const start = it.start ?? cursor;
    const end = start + (it.duration ?? 0);
    cursor = Math.max(cursor, end + (it.duration ? s.gap : 0));
    return { id: it.id, start, end, track: it.track };
  });
}

export const storyLength = (s: Pick<Story, 'items' | 'gap'>): number => layoutStory(s).reduce((m, x) => Math.max(m, x.end), 0);

/** Text split into chunks the engine handles well (sentences, ≤ max characters each). */
export function chunkText(text: string, max = 600): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean ? [clean] : [];
  const sentences = clean.match(/[^.!?…]+[.!?…]+["'”’)]*\s*|[^.!?…]+$/g) ?? [clean];
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > max && cur) { out.push(cur.trim()); cur = ''; }
    if (s.length > max) { for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim()); continue; }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// ── Speech to text (long recordings) ───────────────────────────────────────
// Whisper hears at most 30 seconds at a time, so long audio is cut at quiet moments into parts.

export interface Segment { start: number; end: number; text: string }

/**
 * Where to cut mono samples into parts of about `target` seconds (never over `max`): in each
 * window [min, max] after the last cut, the quietest 0.2 s is chosen, so cuts fall between words.
 * Returns the cut positions in samples, ending with the total length.
 */
export function splitPoints(samples: Float32Array, rate: number, target = 25, min = 15, max = 28): number[] {
  const total = samples.length;
  const frame = Math.max(1, Math.floor(rate * 0.2));
  const cuts: number[] = [];
  let last = 0;
  while (total - last > max * rate) {
    const from = last + Math.floor(min * rate), to = last + Math.floor(max * rate) - frame;
    let best = last + Math.floor(target * rate), bestE = Infinity;
    for (let i = from; i <= to; i += Math.floor(frame / 2)) {
      let e = 0;
      for (let j = i; j < i + frame; j++) e += samples[j] * samples[j];
      // Prefer quiet spots near the target length.
      const score = e / frame + Math.abs(i - (last + target * rate)) / rate * 1e-6;
      if (score < bestE) { bestE = score; best = i + Math.floor(frame / 2); }
    }
    cuts.push(best);
    last = best;
  }
  cuts.push(total);
  return cuts;
}

/** 75.5 → "1:15", 3725 → "1:02:05". */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** Plain transcript, optionally with a [m:ss] time before each part. */
export const transcriptText = (segs: Segment[], times = false) => segs.filter((s) => s.text.trim()).map((s) => (times ? `[${clock(s.start)}] ${s.text.trim()}` : s.text.trim())).join(times ? '\n' : ' ');

/** Subtitles (.srt). */
export function toSrt(segs: Segment[]): string {
  const t = (x: number) => { const ms = Math.round(x * 1000); const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  return segs.filter((s) => s.text.trim()).map((s, i) => `${i + 1}\n${t(s.start)} --> ${t(s.end)}\n${s.text.trim()}\n`).join('\n');
}

/** What Chat is asked to do with a transcript. `prompt` empty = open the chat and let you ask. */
export const TRANSCRIPT_ACTIONS: { id: string; label: string; prompt: string }[] = [
  { id: 'summary', label: 'Summarize', prompt: 'Summarize the attached transcript: a short overview first, then the main points as bullets.' },
  { id: 'points', label: 'Key Points and Action Items', prompt: 'From the attached transcript, list the key points, any decisions, and every action item (who does what, by when, if said).' },
  { id: 'notes', label: 'Meeting Notes', prompt: 'Turn the attached transcript into clean meeting notes with headings: topics discussed, decisions, open questions, next steps.' },
  { id: 'clean', label: 'Clean Up the Text', prompt: 'Rewrite the attached transcript as clean, readable text: fix punctuation and paragraphs, remove filler words, keep the meaning and the speaker’s words.' },
  { id: 'ask', label: 'Ask About It…', prompt: '' },
];

// ── Translation (speech to text, 0.9.6) ────────────────────────────────────
// Whisper writes in the language spoken. Translating is done by the chat model, a few thousand
// characters at a time, so it works for any pair of languages (Whisper itself only translates to English).

export const TRANSLATE_LANGS = ['English', 'Portuguese (Portugal)', 'Portuguese (Brazil)', 'Spanish', 'French', 'German', 'Italian', 'Dutch', 'Polish', 'Ukrainian', 'Russian', 'Chinese', 'Japanese', 'Korean', 'Arabic', 'Hindi', 'Turkish'];

/** Parts a translation request handles well: whole sentences, at most `max` characters. */
export const translationParts = (text: string, max = 2400): string[] => chunkText(text, max);

export const translatePrompt = (target: string, part: string): string =>
  `Translate the text between the markers into ${target}. Keep the meaning, tone and names; keep paragraph breaks. Reply with the translation only: no notes, no quotes, no markers.\n\n<<<\n${part}\n>>>`;

/**
 * Ways models mark their thinking (0.21.5). Lotus only knew <think>; Gemma 4 writes
 * `<|channel>thought … <channel|>` and other models use their own markers, so on a call the thinking
 * was read out and then the answer, which repeats much of it.
 */
const THINK_MARKS: { open: RegExp; close: RegExp }[] = [
  { open: /<(think|thinking|thought|reasoning)>/i, close: /<\/(think|thinking|thought|reasoning)>/i },
  { open: /<\|channel\|?>\s*(thought|analysis)\b(<\|message\|>)?/i, close: /<\|?channel\|>|<\|end\|>/i },
  { open: /\[THINK\]/i, close: /\[\/THINK\]/i },
];
/** Leftover markers around the answer (gpt-oss's final channel, a stray Gemma channel tag). */
const STRAY_MARKS = /<\|start\|>assistant|<\|channel\|>\s*final\s*<\|message\|>|<\|?channel\|?>|<\|message\|>|<\|end\|>|<\|return\|>|<\/?(think|thinking|thought|reasoning)>|\[\/?THINK\]/gi;

/**
 * What a model reply says out loud: thinking blocks removed, an unfinished one held back, everything
 * before a closing marker with no opening one dropped (the template opened the thinking), and a marker
 * still being written at the end held back. `final` drops an unfinished thinking block instead of waiting.
 */
export function spokenPart(raw: string, final = false): string {
  // gpt-oss's answer header first, so its channel tag isn't taken for the end of a thought.
  let t = raw.replace(/<\|start\|>assistant|<\|channel\|>\s*final\s*<\|message\|>/gi, '');
  for (const m of THINK_MARKS) {
    for (;;) {
      const o = m.open.exec(t), c = m.close.exec(t);
      if (c && (!o || c.index < o.index)) { t = t.slice(c.index + c[0].length); continue; }
      if (!o) break;
      const rest = t.slice(o.index + o[0].length);
      const end = m.close.exec(rest);
      if (!end) { t = t.slice(0, o.index); break; }
      t = t.slice(0, o.index) + rest.slice(end.index + end[0].length);
    }
  }
  t = t.replace(STRAY_MARKS, '');
  if (!final) { const tail = /(<[|/\w]{0,14}|\[\/?[A-Z]{0,5})$/i.exec(t); if (tail) t = t.slice(0, tail.index); }
  return t.replace(/^\s+/, '');
}

/** A model reply without its thinking and stray markers. */
export function cleanModelText(s: string): string {
  return spokenPart(s, true).replace(/^\s*<<<\s*|\s*>>>\s*$/g, '').trim();
}

// ── Voice calls (0.9.6) ────────────────────────────────────────────────────

/**
 * Complete sentences at the start of a reply that is still streaming, so they can be spoken while
 * the rest is written. Returns the sentences and what is left. `final` flushes everything.
 */
export function takeSentences(buf: string, final = false): { sentences: string[]; rest: string } {
  const sentences: string[] = [];
  // Sentence ends: punctuation (plus closing quotes) followed by a space.
  const re = /[.!?…]+["'”’)]*(?=\s)/g;
  let from = 0, m: RegExpExecArray | null;
  while ((m = re.exec(buf))) {
    const end = m.index + m[0].length;
    const piece = buf.slice(from, end).trim();
    // Very short pieces ("Olá!", "Dr.", "1.") are joined with what follows.
    if (piece.length < 12) continue;
    sentences.push(piece);
    from = end;
  }
  let rest = buf.slice(from).replace(/^\s+/, '');
  if (final && rest.trim()) { sentences.push(rest.trim()); rest = ''; }
  return { sentences, rest };
}

/**
 * The start of a long first sentence, up to a comma (or ; : —) after at least 30 characters, so a
 * call can start speaking before the whole sentence is written (0.15.0). Null when there is none yet.
 * Numbers like "1,000" aren't cut.
 */
export function firstClause(buf: string): { clause: string; rest: string } | null {
  const re = /[,;:—–](?=\s)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(buf))) {
    const end = m.index + m[0].length;
    if (end < 30) continue;
    const clause = buf.slice(0, end).trim();
    if (clause.split(/\s+/).length < 5) continue;
    return { clause, rest: buf.slice(end).replace(/^\s+/, '') };
  }
  return null;
}

export interface CallTurn { role: 'user' | 'assistant'; text: string; ts: number }
export interface CallLog { id: string; title: string; started: number; ended?: number; turns: CallTurn[]; memory: boolean }

/** The system prompt for a voice call: short spoken replies in the caller's language. */
export function callSystemPrompt(o: { persona?: string; date: Date; recent?: CallTurn[] }): string {
  let s = `${o.persona?.trim() || 'You are Lotus, a warm and helpful assistant running on the user\'s own computer.'}

You are on a live voice call. Everything you write is spoken aloud, so:
- Answer in one to three short sentences unless the user asks for more.
- Speak naturally, like a person on the phone. No lists, headings, tables, code, emoji or markdown.
- Reply in the language the user speaks.
- If you did not catch something, say so and ask them to repeat it.
Today is ${o.date.toLocaleDateString('en-GB', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`;
  if (o.recent?.length) {
    s += `\n\nThe end of your previous call with the user, for continuity (don't repeat it unless asked):\n${o.recent.map((t) => `${t.role === 'user' ? 'User' : 'You'}: ${t.text}`).join('\n')}`;
  }
  return s;
}

/** A short title for a call: its first thing the user said. */
export const callTitle = (turns: CallTurn[]): string => {
  const first = turns.find((t) => t.role === 'user')?.text.trim() ?? '';
  return first ? (first.length > 48 ? `${first.slice(0, 46).trim()}…` : first) : 'Voice call';
};
