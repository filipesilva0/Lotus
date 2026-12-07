// Voice studio 2 (0.32): the plain logic behind voices that act. No DOM, no kv, so the tests and the
// island can use it too.
//   delivery      a mood (calm, happy, sad, whisper…), an amount and an energy level, plus tags in the
//                 text like [pause] or [whisper], turned into how each part is spoken
//   design        "warm older man, slow, British" → the closest voice on this PC, shaped to match
//   personalities a voice's way of talking, used by calls and read-aloud
//   languages     which languages each engine can speak, for "same voice, any language"
//   audiobooks    long texts cut into chapters, and WAV files joined without decoding them
//   stories       a script written by the chat model, and a cast picked from the voices on this PC
//   speakers      who said what: speaker turns from sherpa-onnx turned into parts Whisper can hear
//   engines       every voice engine with what it is good at and whether it fits this PC

import { chunkText, type Effects, type Segment, type VoiceOption } from './studio';

// ── Delivery ───────────────────────────────────────────────────────────────

export type Mood = 'neutral' | 'calm' | 'warm' | 'happy' | 'excited' | 'sad' | 'serious' | 'angry' | 'scared' | 'whisper' | 'shout';

export interface Delivery {
  mood: Mood;
  /** How strongly the mood shows, 0…1 (missing = 0.6). */
  amount?: number;
  /** −1 (slow, low, soft) … +1 (quick, bright, loud). */
  energy?: number;
}

export const NEUTRAL: Delivery = { mood: 'neutral', amount: 0.6, energy: 0 };

export const MOODS: { id: Mood; label: string; hint: string }[] = [
  { id: 'neutral', label: 'Natural', hint: 'As the voice speaks on its own.' },
  { id: 'calm', label: 'Calm', hint: 'Slower and softer, for bedtime stories and meditation.' },
  { id: 'warm', label: 'Warm', hint: 'Friendly and close, a little fuller.' },
  { id: 'happy', label: 'Happy', hint: 'A brighter, lighter voice.' },
  { id: 'excited', label: 'Excited', hint: 'Quick, bright and loud.' },
  { id: 'sad', label: 'Sad', hint: 'Slow, low and quiet.' },
  { id: 'serious', label: 'Serious', hint: 'Steady and firm, like the news.' },
  { id: 'angry', label: 'Angry', hint: 'Hard, loud and a little rough.' },
  { id: 'scared', label: 'Scared', hint: 'Quick, high and shaky.' },
  { id: 'whisper', label: 'Whisper', hint: 'Quiet and breathy.' },
  { id: 'shout', label: 'Shout', hint: 'Loud, from across the room.' },
];

/** How each mood changes a voice at full amount: speed (×), tape pitch (semitones) and effects. */
const MOOD_SHAPE: Record<Mood, { speed: number; pitch: number; fx: Partial<Effects> }> = {
  neutral: { speed: 1, pitch: 0, fx: {} },
  calm: { speed: 0.88, pitch: -0.5, fx: { volume: -2, treble: -2, bass: 1 } },
  warm: { speed: 0.95, pitch: -0.5, fx: { bass: 3, treble: -1, room: 0.08 } },
  happy: { speed: 1.06, pitch: 1, fx: { treble: 2, volume: 1 } },
  excited: { speed: 1.14, pitch: 1.5, fx: { treble: 3, volume: 3, compress: 0.3 } },
  sad: { speed: 0.84, pitch: -1, fx: { volume: -3, treble: -3, bass: 1 } },
  serious: { speed: 0.95, pitch: -0.5, fx: { bass: 2, compress: 0.4 } },
  angry: { speed: 1.06, pitch: 0.5, fx: { volume: 3, drive: 0.25, treble: 2, compress: 0.5 } },
  scared: { speed: 1.12, pitch: 1.5, fx: { volume: -1, tremble: 0.5 } },
  whisper: { speed: 0.9, pitch: 0, fx: { volume: -7, bass: -8, treble: 5, air: 0.7 } },
  shout: { speed: 1.05, pitch: 1, fx: { volume: 4, drive: 0.3, treble: 3, compress: 0.6, room: 0.2 } },
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * What a delivery does to a voice: a speed factor, a pitch change and extra effects. Pitch is a tape
 * change (it also speeds the voice up), so the speed asked from the engine is lowered to make up for it.
 */
export function deliveryShape(d: Partial<Delivery> | null | undefined): { speed: number; pitch: number; fx: Partial<Effects> } {
  const mood = d?.mood && MOOD_SHAPE[d.mood] ? d.mood : 'neutral';
  const amount = clamp(d?.amount ?? 0.6, 0, 1);
  const energy = clamp(d?.energy ?? 0, -1, 1);
  const m = MOOD_SHAPE[mood];
  const speed = (1 + (m.speed - 1) * amount) * (1 + energy * 0.08);
  const pitch = m.pitch * amount + energy * 0.5;
  const fx: Partial<Effects> = {};
  for (const [k, v] of Object.entries(m.fx) as [keyof Effects, number][]) (fx as Record<string, number>)[k] = round2(v * amount);
  if (energy) fx.volume = round2((fx.volume ?? 0) + energy * 2);
  return { speed: round2(clamp(speed, 0.6, 1.6)), pitch: round2(clamp(pitch, -4, 4)), fx };
}

export const isNeutral = (d?: Partial<Delivery> | null): boolean => !d || ((d.mood ?? 'neutral') === 'neutral' && !(d.energy ?? 0));

/** Tags you can type in the text. Moods last until the next mood tag or [normal]. */
export const DELIVERY_TAGS: { tag: string; does: string }[] = [
  { tag: '[pause]', does: 'a short pause (or [pause 2s])' },
  { tag: '[long pause]', does: 'a two-second pause' },
  { tag: '[whisper]', does: 'whisper from here' },
  { tag: '[shout]', does: 'shout from here' },
  { tag: '[happy] [sad] [calm] [excited] [serious] [angry] [scared] [warm]', does: 'that mood from here' },
  { tag: '[slow] [fast]', does: 'slower or quicker from here' },
  { tag: '[normal]', does: 'back to the voice’s own way' },
  { tag: '[laugh] [sigh] [gasp] [hmm]', does: 'a little sound' },
];

/** Little sounds made from words, since the voice engines can't laugh on their own. */
const SOUNDS: Record<string, string> = { laugh: 'Ha ha!', laughs: 'Ha ha!', chuckle: 'Heh.', sigh: 'Haah…', gasp: 'Oh!', hmm: 'Hmm…', cough: 'Ahem.', yawn: 'Aaah…' };

export interface DeliveryPart {
  text: string;
  /** Speed factor on top of the voice's own. */
  speed: number;
  /** Tape pitch in semitones. */
  pitch: number;
  fx: Partial<Effects>;
  /** Silence after this part, in seconds. */
  pause: number;
}

/** Effects added together (volumes and EQ add up; amounts take the larger). */
export function stackEffects(a: Partial<Effects>, b: Partial<Effects>): Partial<Effects> {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    if (typeof v === 'number' && typeof cur === 'number') out[k] = ['volume', 'bass', 'treble', 'pitch'].includes(k) ? round2(cur + v) : Math.max(cur, v);
    else out[k] = v;
  }
  return out as Partial<Effects>;
}

/**
 * Text with delivery tags → the parts to speak, in order. `base` is the delivery picked for the whole
 * text. Unknown tags ("[Note]") are read as written. A pause tag between two parts adds silence.
 */
export function planDelivery(text: string, base?: Partial<Delivery> | null, o: { gap?: number } = {}): DeliveryPart[] {
  const gap = o.gap ?? 0.25;
  const parts: DeliveryPart[] = [];
  let mood: Partial<Delivery> = { ...NEUTRAL, ...(base ?? {}) };
  let pace = 1;
  const push = (t: string) => {
    const clean = t.replace(/\s+/g, ' ').trim();
    if (!clean || !/[\p{L}\p{N}]/u.test(clean)) return;
    const s = deliveryShape(mood);
    parts.push({ text: clean, speed: round2(s.speed * pace), pitch: s.pitch, fx: s.fx, pause: gap });
  };
  const pauseAfter = (sec: number) => { const last = parts[parts.length - 1]; if (last) last.pause = round2(Math.max(last.pause, sec)); else parts.push({ text: '', speed: 1, pitch: 0, fx: {}, pause: sec }); };
  const re = /\[([^\]\n]{1,24})\]/g;
  let from = 0, m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const raw = m[1].trim().toLowerCase().replace(/^\//, 'end ');
    const known = (() => {
      const p = /^(?:(long|short)\s+)?pause(?:\s+(\d+(?:\.\d+)?)\s*s?)?$/.exec(raw);
      if (p) return () => { push(text.slice(from, m!.index)); pauseAfter(p[2] ? clamp(Number(p[2]), 0.1, 10) : p[1] === 'long' ? 2 : p[1] === 'short' ? 0.35 : 0.8); };
      if (raw === 'breath' || raw === 'beat') return () => { push(text.slice(from, m!.index)); pauseAfter(0.5); };
      if (SOUNDS[raw]) return () => { push(text.slice(from, m!.index)); push(SOUNDS[raw]); };
      if (raw === 'slow' || raw === 'slowly') return () => { push(text.slice(from, m!.index)); pace = 0.85; };
      if (raw === 'fast' || raw === 'quickly' || raw === 'quick') return () => { push(text.slice(from, m!.index)); pace = 1.15; };
      if (raw === 'normal' || raw.startsWith('end ')) return () => { push(text.slice(from, m!.index)); mood = { ...NEUTRAL, ...(base ?? {}) }; pace = 1; };
      const mo = MOODS.find((x) => x.id === raw || x.label.toLowerCase() === raw || (raw === 'whispers' && x.id === 'whisper') || (raw === 'shouts' && x.id === 'shout') || (raw === 'yell' && x.id === 'shout'));
      if (mo) return () => { push(text.slice(from, m!.index)); mood = { mood: mo.id, amount: base?.amount ?? 0.8, energy: base?.energy ?? 0 }; };
      return null;
    })();
    if (!known) continue;
    known();
    from = m.index + m[0].length;
  }
  push(text.slice(from));
  // A pause tag before any words leaves an empty part: fold its silence into a lead-in.
  return parts.filter((p, i) => p.text || i === 0);
}

/** True when the text has a tag Lotus acts on, so it must be spoken in parts. */
export const hasDeliveryTags = (text: string): boolean => planDelivery(text).length > 1 || /\[(?:long\s+|short\s+)?pause|\[(?:laugh|sigh|gasp|hmm)/i.test(text);

/** The parts cut to what the engine handles well (long parts in sentences), keeping each part's pause. */
export function deliveryChunks(parts: DeliveryPart[], max = 600): DeliveryPart[] {
  return parts.flatMap((p) => {
    if (!p.text) return [p];
    const c = chunkText(p.text, max);
    return c.map((t, i) => ({ ...p, text: t, pause: i === c.length - 1 ? p.pause : 0.25 }));
  });
}

// ── Voice design from a description ────────────────────────────────────────

export interface VoiceTraits { gender?: 'f' | 'm'; lang?: string; accent?: 'us' | 'uk' | 'br' | 'pt' | 'mx' | 'es' }

/** Who each built-in Piper voice is (from its model card). */
const PIPER_PEOPLE: Record<string, 'f' | 'm'> = {
  lessac: 'f', amy: 'f', ryan: 'm', alba: 'f', tugão: 'm', tugao: 'm', faber: 'm', dii: 'f', miro: 'm', cadu: 'm', davefx: 'm', ald: 'm',
  siwis: 'f', thorsten: 'm', paola: 'f', pim: 'm', gosia: 'f', irina: 'f', dfki: 'm', kareem: 'm', priyamvada: 'f', huayan: 'f',
};
const LANG_WORDS: [RegExp, string, VoiceTraits['accent']?][] = [
  [/\b(british|english accent|uk|england|london|scottish)\b/i, 'en', 'uk'], [/\b(american|us|usa|texan|new york)\b/i, 'en', 'us'],
  [/\b(brazil|brazilian|brasileir[oa])\b/i, 'pt', 'br'], [/\b(portugal|european portuguese|portugu[eê]s|portuguese|lisbon)\b/i, 'pt', 'pt'],
  [/\b(mexic\w*)\b/i, 'es', 'mx'], [/\b(spanish|spain|español|castilian)\b/i, 'es', 'es'],
  [/\b(french|français|paris)\b/i, 'fr'], [/\b(german|deutsch)\b/i, 'de'], [/\b(italian|italiano)\b/i, 'it'], [/\b(dutch)\b/i, 'nl'],
  [/\b(polish)\b/i, 'pl'], [/\b(russian)\b/i, 'ru'], [/\b(ukrainian)\b/i, 'uk'], [/\b(turkish)\b/i, 'tr'], [/\b(arabic)\b/i, 'ar'],
  [/\b(hindi|indian)\b/i, 'hi'], [/\b(chinese|mandarin)\b/i, 'zh'], [/\b(english)\b/i, 'en'],
];
const LANG_OF_TITLE: [RegExp, string, VoiceTraits['accent']?][] = [
  [/US English/i, 'en', 'us'], [/British English/i, 'en', 'uk'], [/European Portuguese/i, 'pt', 'pt'], [/Brazilian Portuguese/i, 'pt', 'br'],
  [/Spanish, Mexico/i, 'es', 'mx'], [/Spanish/i, 'es', 'es'], [/French/i, 'fr'], [/German/i, 'de'], [/Italian/i, 'it'], [/Dutch/i, 'nl'], [/Polish/i, 'pl'],
  [/Russian/i, 'ru'], [/Ukrainian/i, 'uk'], [/Turkish/i, 'tr'], [/Arabic/i, 'ar'], [/Hindi/i, 'hi'], [/Chinese/i, 'zh'],
];

/** What Lotus knows about a voice option: gender and language, from its name and model. */
export function traitsOf(o: Pick<VoiceOption, 'name' | 'detail'>): VoiceTraits {
  const k = /^([ab])([fm])_/.exec(o.name) ?? /· (US|UK) English, (female|male)/.exec(o.name);
  if (k) {
    const us = k[1] === 'a' || k[1] === 'US';
    return { gender: k[2] === 'f' || k[2] === 'female' ? 'f' : 'm', lang: 'en', accent: us ? 'us' : 'uk' };
  }
  const t: VoiceTraits = {};
  for (const [re, lang, accent] of LANG_OF_TITLE) if (re.test(o.name)) { t.lang = lang; t.accent = accent; break; }
  const first = o.name.split(/[·(]/)[0].trim().toLowerCase();
  if (PIPER_PEOPLE[first]) t.gender = PIPER_PEOPLE[first];
  return t;
}

export interface VoiceDesign {
  /** The voice option it starts from. */
  base: VoiceOption;
  speed: number;
  effects: Partial<Effects>;
  delivery: Delivery;
  /** A short plain-words explanation, one item per thing Lotus matched. */
  why: string[];
  /** 0.38: a voice Lotus can download that fits the description better (language, accent, gender). */
  get?: { id: string; title: string };
  /** Asked for something no voice here has (a language, a woman's voice…). */
  missing: string[];
}

/** A small stable number from a text, so the same description picks the same voice. */
const hashOf = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

/**
 * "warm older man, slow, British" → the closest voice here, with speed, effects and a mood to match.
 * Works with every voice engine and on every PC (no extra model): it picks among the voices you have
 * and shapes them. Voices you copied are left out (designs start from built-in speakers).
 */
export function designVoice(description: string, options: VoiceOption[], catalog: { id: string; title: string }[] = []): VoiceDesign | null {
  const d = ` ${description.toLowerCase()} `;
  const pool = options.filter((o) => o.ready && !o.mine);
  if (!pool.length) return null;
  const why: string[] = [], missing: string[] = [];
  const want: VoiceTraits = {};
  if (/\b(woman|women|female|girl|lady|she|her|mother|mom|mum|grandma|grandmother|queen|actress|princess|aunt)\b/.test(d)) want.gender = 'f';
  else if (/\b(man|men|male|boy|guy|he|his|father|dad|grandpa|grandfather|king|actor|prince|uncle|gentleman)\b/.test(d)) want.gender = 'm';
  for (const [re, lang, accent] of LANG_WORDS) if (re.test(d)) { want.lang = lang; want.accent = accent; break; }

  const score = (o: VoiceOption) => {
    const t = traitsOf(o);
    let s = 0;
    if (want.lang) s += t.lang === want.lang ? 10 : t.lang ? -10 : -3;
    if (want.accent && t.accent === want.accent) s += 3;
    if (want.gender) s += t.gender === want.gender ? 5 : t.gender ? -5 : 0;
    if (/kokoro/i.test(o.detail)) s += 1; // the most natural built-in speakers
    if (!want.lang && t.lang && t.lang !== 'en') s -= 2; // English unless asked
    return s;
  };
  const h = hashOf(d);
  const ranked = [...pool].sort((a, b) => score(b) - score(a) || ((hashOf(a.id) ^ h) - (hashOf(b.id) ^ h)));
  const best = score(ranked[0]);
  // Several equally good voices: let the description choose among them, so different words give different voices.
  const ties = ranked.filter((o) => score(o) === best);
  const base = ties[h % ties.length];
  const bt = traitsOf(base);
  // 0.38 (critique #9): "Friendly Brazilian woman" quietly became a European Portuguese voice. Say what
  // is missing, accent included, and name a voice Lotus can download that fits.
  const langName = LANG_NAME[want.lang ?? ''] ?? 'that language';
  const accentName = want.accent ? ACCENT_NAME[want.accent] : undefined;
  if (want.lang && bt.lang !== want.lang) missing.push(`a voice in ${accentName ?? langName}`);
  else if (want.accent && bt.accent && bt.accent !== want.accent) missing.push(`a ${accentName} voice (${base.name} has a ${ACCENT_NAME[bt.accent] ?? 'different'} accent)`);
  if (want.gender && bt.gender && bt.gender !== want.gender) missing.push(want.gender === 'f' ? `a woman’s voice in ${accentName ?? langName}` : `a man’s voice in ${accentName ?? langName}`);
  let get: VoiceDesign['get'];
  if (missing.length && want.lang) {
    const fits = catalog.map((c) => ({ c, t: traitsOf({ name: c.title, detail: '' }) }))
      .filter(({ t }) => t.lang === want.lang && (!want.accent || !t.accent || t.accent === want.accent))
      .sort((a, b) => Number(b.t.accent === want.accent) - Number(a.t.accent === want.accent) || Number(b.t.gender === want.gender) - Number(a.t.gender === want.gender));
    if (fits[0]) get = { id: fits[0].c.id, title: fits[0].c.title };
  }
  why.push(`Starts from ${base.name}`);

  let speed = 1, pitch = 0;
  const fx: Partial<Effects> = {};
  const add = (p: Partial<Effects>) => Object.assign(fx, stackEffects(fx, p));
  const has = (re: RegExp) => re.test(d);
  if (has(/\b(old|older|elderly|aged|grandpa|grandma|grandfather|grandmother|wise|ancient)\b/)) { pitch -= 1; speed *= 0.93; add({ bass: 2, tremble: 0.15 }); why.push('older: a little lower and slower'); }
  if (has(/\b(young|teen|teenage|youthful)\b/)) { pitch += 1; speed *= 1.04; add({ treble: 1 }); why.push('younger: a little higher'); }
  if (has(/\b(child|kid|little girl|little boy)\b/)) { pitch += 3; speed *= 1.05; why.push('a child: much higher'); }
  if (has(/\b(deep|low|bass|baritone|booming)\b/)) { pitch -= 2; add({ bass: 4 }); why.push('deep: lower with more bass'); }
  if (has(/\b(high|high-pitched|squeaky|bright)\b/)) { pitch += 1.5; add({ treble: 2 }); why.push('bright: higher and clearer'); }
  if (has(/\b(warm|cosy|cozy|kind|gentle|soothing)\b/)) { add({ bass: 3, treble: -1 }); why.push('warm: fuller sound'); }
  if (has(/\b(slow|slowly|relaxed|unhurried)\b/)) { speed *= 0.86; why.push('slow'); }
  if (has(/\b(fast|quick|quickly|rapid|energetic|lively)\b/)) { speed *= 1.12; why.push('quick'); }
  if (has(/\b(soft|quiet|softly|shy)\b/)) { add({ volume: -3, treble: -1 }); why.push('soft'); }
  if (has(/\b(loud|powerful|strong|commanding|bold)\b/)) { add({ volume: 2, compress: 0.4 }); why.push('strong'); }
  if (has(/\b(raspy|gravelly|rough|husky|smoker)\b/)) { add({ drive: 0.3, bass: 1 }); why.push('raspy: a little rough'); }
  if (has(/\b(breathy|airy|whispery)\b/)) { add({ air: 0.4 }); why.push('breathy'); }
  if (has(/\b(nervous|shaky|trembling|frail)\b/)) { add({ tremble: 0.5 }); why.push('shaky'); }
  if (has(/\b(robot|robotic|android|machine|ai voice)\b/)) { add({ robot: 0.6 }); why.push('robot'); }
  if (has(/\b(radio|announcer|vintage|old-time)\b/)) { add({ band: 'radio' }); why.push('old radio'); }
  if (has(/\b(phone|telephone|on the phone)\b/)) { add({ band: 'phone' }); why.push('over the phone'); }
  if (has(/\b(megaphone|bullhorn|stadium announcer)\b/)) { add({ band: 'megaphone' }); why.push('megaphone'); }
  if (has(/\b(hall|cathedral|church|cave|echo|echoing|epic)\b/)) { add({ room: 0.55, echo: has(/\b(cave|echo|echoing)\b/) ? 0.3 : 0 }); why.push('a big room'); }
  if (has(/\b(ghost|ghostly|spooky|haunted|eerie)\b/)) { add({ chorus: 0.5, room: 0.5, air: 0.3 }); pitch -= 0.5; why.push('ghostly'); }
  if (has(/\b(narrator|storyteller|audiobook|documentary|podcast|news|newsreader|presenter)\b/)) { add({ compress: 0.4, normalize: true }); why.push('even, clear narration'); }

  const mood: Mood = has(/\b(whisper|whispering)\b/) ? 'whisper' : has(/\b(cheerful|happy|joyful|bubbly|upbeat|friendly)\b/) ? 'happy' : has(/\b(excited|enthusiastic|hyper)\b/) ? 'excited'
    : has(/\b(sad|melancholy|tired|weary|gloomy)\b/) ? 'sad' : has(/\b(calm|serene|peaceful|meditation|sleepy)\b/) ? 'calm' : has(/\b(serious|stern|formal|authoritative)\b/) ? 'serious'
      : has(/\b(angry|grumpy|furious|villain)\b/) ? 'angry' : has(/\b(scared|afraid|frightened)\b/) ? 'scared' : 'neutral';
  if (mood !== 'neutral') why.push(`${MOODS.find((m) => m.id === mood)!.label.toLowerCase()} by default`);
  if (pitch) fx.pitch = round2(clamp((fx.pitch ?? 0) + pitch, -6, 6));
  return { base, speed: round2(clamp(speed, 0.6, 1.6)), effects: fx, delivery: { mood, amount: 0.6, energy: 0 }, why, missing, ...(get ? { get } : {}) };
}

const LANG_NAME: Record<string, string> = { en: 'English', pt: 'Portuguese', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', nl: 'Dutch', pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', zh: 'Chinese' };
const ACCENT_NAME: Record<string, string> = { uk: 'British English', us: 'American English', br: 'Brazilian Portuguese', pt: 'European Portuguese', mx: 'Mexican Spanish', es: 'Spanish (Spain)' };

export const DESIGN_EXAMPLES = ['Warm older man, slow, British', 'Cheerful young woman, quick', 'Deep calm narrator for a documentary', 'Spooky ghost whispering in a big hall', 'Raspy old pirate', 'Friendly Brazilian woman'];

// ── Personalities ──────────────────────────────────────────────────────────

/** A voice's way of talking, saved with the voice and used by calls and read-aloud. */
export interface Personality { id: string; name: string; persona: string; delivery: Delivery }

export const PERSONALITIES: Personality[] = [
  { id: 'helper', name: 'Friendly Helper', persona: 'You are Lotus, a warm, friendly helper. You speak simply and kindly, like a good friend who knows a lot.', delivery: { mood: 'warm', amount: 0.5, energy: 0 } },
  { id: 'narrator', name: 'Calm Narrator', persona: 'You are a calm, thoughtful narrator. You speak slowly and clearly, with a gentle, reassuring tone.', delivery: { mood: 'calm', amount: 0.5, energy: -0.2 } },
  { id: 'coach', name: 'Cheerful Coach', persona: 'You are an upbeat, encouraging coach. You keep things positive, celebrate small wins and suggest the next step.', delivery: { mood: 'happy', amount: 0.6, energy: 0.4 } },
  { id: 'news', name: 'News Anchor', persona: 'You are a clear, professional news anchor. You give the facts first, in short, well-ordered sentences, without slang.', delivery: { mood: 'serious', amount: 0.6, energy: 0 } },
  { id: 'storyteller', name: 'Storyteller', persona: 'You are a playful storyteller. You paint pictures with words, use small surprises and speak with expression.', delivery: { mood: 'warm', amount: 0.7, energy: 0.2 } },
  { id: 'butler', name: 'Polite Butler', persona: 'You are a very polite, slightly formal butler. You are discreet, precise and always courteous.', delivery: { mood: 'serious', amount: 0.4, energy: -0.2 } },
];

/** The persona a call uses: the voice's personality first, then your own instructions from Chat. */
export function personaFor(o: { personality?: string | null; persona?: string | null; name?: string }): string | undefined {
  const p = o.personality?.trim();
  const base = o.persona?.trim();
  if (!p) return base || undefined;
  return [p, base && base !== p ? `Also follow these instructions from the user:\n${base}` : ''].filter(Boolean).join('\n\n');
}

// ── Languages (same cloned voice, any language) ────────────────────────────

/** Languages each engine can speak, by voice model id or engine. */
export const ENGINE_LANGUAGES: Record<string, string[]> = {
  gptsovits: ['English', 'Chinese', 'Japanese', 'Korean', 'Cantonese'],
  zipvoice: ['English', 'Chinese'],
  'pocket-tts': ['English'],
  kokoro: ['English'],
  // 0.44: ZONOS3-Mini speaks 40+ languages (Portuguese is Brazilian); these are the ones Lotus translates to.
  'zonos3-mini': ['English', 'Portuguese', 'Spanish', 'French', 'German', 'Italian', 'Dutch', 'Polish', 'Russian', 'Ukrainian', 'Turkish', 'Arabic', 'Hindi', 'Chinese', 'Japanese', 'Korean'],
};
/** GPT-SoVITS language codes. */
export const GSV_LANG_CODES: Record<string, string> = { English: 'en', Chinese: 'zh', Japanese: 'ja', Korean: 'ko', Cantonese: 'yue' };

/** The languages a voice can speak: cloning engines from the table, built-in speakers from their model. */
export function voiceLanguages(model: string, title = ''): string[] {
  if (ENGINE_LANGUAGES[model]) return ENGINE_LANGUAGES[model];
  for (const [re, lang] of LANG_OF_TITLE) if (re.test(title)) return [LANG_NAMES[lang] ?? lang];
  return ['English'];
}
const LANG_NAMES: Record<string, string> = { en: 'English', pt: 'Portuguese', es: 'Spanish', fr: 'French', de: 'German', it: 'Italian', nl: 'Dutch', pl: 'Polish', ru: 'Russian', uk: 'Ukrainian', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', zh: 'Chinese' };

/** The first word of a translation target ("Portuguese (Brazil)" → "Portuguese"). */
export const langRoot = (l: string) => l.replace(/\s*\(.*\)$/, '').trim();

/** Whether a voice can say text in `lang` (a TRANSLATE_LANGS name); 'unknown' for user-picked engines. */
export function canSpeakIn(model: string, title: string, lang: string): boolean {
  return voiceLanguages(model, title).some((l) => l === langRoot(lang));
}

// ── Long texts: chapters and audiobooks ────────────────────────────────────

export interface Chapter { title: string; text: string }

const CHAPTER_LINE = /^(?:#{1,3}\s+(.+)|((?:chapter|cap[íi]tulo|chapitre|kapitel|capitolo|hoofdstuk|rozdział|part|parte|partie|teil|book|livro|libro|prologue|prólogo|prologo|epilogue|epílogo|epilogo)\b[^\n]{0,80}))$/i;

/**
 * A long text cut into chapters: Markdown headings ("# One") and lines like "Chapter 3" or
 * "Capítulo IV" start one. A text with none is cut into parts of about `partChars` characters at
 * paragraph breaks. Text before the first heading is its own "Opening" chapter.
 */
export function splitChapters(text: string, o: { partChars?: number } = {}): Chapter[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const found: Chapter[] = [];
  let cur: Chapter | null = null;
  const lead: string[] = [];
  for (const line of lines) {
    const m = CHAPTER_LINE.exec(line.trim());
    if (m && line.trim().length <= 90) { if (cur) found.push(cur); cur = { title: (m[1] ?? m[2]).replace(/[#*_]+/g, '').trim(), text: '' }; continue; }
    if (cur) cur.text += `${line}\n`; else lead.push(line);
  }
  if (cur) found.push(cur);
  const tidy = (c: Chapter) => ({ title: c.title, text: c.text.replace(/\n{3,}/g, '\n\n').trim() });
  if (found.length) {
    const opening = lead.join('\n').trim();
    return [...(opening ? [{ title: 'Opening', text: opening }] : []), ...found.map(tidy)].filter((c) => c.text);
  }
  const all = text.trim();
  if (!all) return [];
  const max = o.partChars ?? 12000;
  if (all.length <= max) return [{ title: 'Part 1', text: all }];
  const paras = all.split(/\n\s*\n+/);
  const out: Chapter[] = [];
  let buf = '';
  for (const p of paras) {
    if (buf && (buf + p).length > max) { out.push({ title: `Part ${out.length + 1}`, text: buf.trim() }); buf = ''; }
    buf += `${p}\n\n`;
  }
  if (buf.trim()) out.push({ title: `Part ${out.length + 1}`, text: buf.trim() });
  return out;
}

/** Long enough to offer an audiobook: chapter headings, or more than about five minutes of speech. */
export const isLongText = (text: string): boolean => text.length > 5000 || splitChapters(text).length > 1;

/** Roughly how long a text takes to say (about 15 characters a second at normal speed). */
export const speakSeconds = (text: string, speed = 1) => Math.round(text.replace(/\s+/g, ' ').trim().length / 15 / Math.max(0.5, speed));

/** A WAV file's format and where its sound starts. Null when it isn't a plain PCM WAV. */
export function wavInfo(b: Uint8Array): { rate: number; channels: number; bits: number; dataAt: number; dataLen: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let at = 12, rate = 0, channels = 0, bits = 0, fmt = 0;
  while (at + 8 <= b.length) {
    const id = tag(at), len = v.getUint32(at + 4, true);
    if (id === 'fmt ') { fmt = v.getUint16(at + 8, true); channels = v.getUint16(at + 10, true); rate = v.getUint32(at + 12, true); bits = v.getUint16(at + 22, true); }
    if (id === 'data') return fmt === 1 || fmt === 0xfffe ? { rate, channels, bits, dataAt: at + 8, dataLen: Math.min(len, b.length - at - 8) } : null;
    at += 8 + len + (len % 2);
  }
  return null;
}

/**
 * Joins WAV files of the same format into one without decoding them (a long audiobook would not fit
 * in the window's memory as decoded audio). Adds `pause` seconds of silence between files.
 */
export function concatWavs(files: Uint8Array[], pause = 0.6): Uint8Array {
  const infos = files.map(wavInfo);
  const f = infos[0];
  if (!f || infos.some((i) => !i || i.rate !== f.rate || i.channels !== f.channels || i.bits !== f.bits)) throw new Error('These parts were made with different voices or settings, so Lotus can’t join them into one file. Save the chapters one by one instead.');
  const frame = f.channels * (f.bits / 8);
  const gap = Math.round(pause * f.rate) * frame;
  const total = infos.reduce((s, i) => s + i!.dataLen, 0) + gap * Math.max(0, files.length - 1);
  const out = new Uint8Array(44 + total);
  const v = new DataView(out.buffer);
  const w = (o: number, s: string) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  w(0, 'RIFF'); v.setUint32(4, 36 + total, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, f.channels, true); v.setUint32(24, f.rate, true); v.setUint32(28, f.rate * frame, true); v.setUint16(32, frame, true); v.setUint16(34, f.bits, true);
  w(36, 'data'); v.setUint32(40, total, true);
  let at = 44;
  files.forEach((b, k) => { const i = infos[k]!; out.set(b.subarray(i.dataAt, i.dataAt + i.dataLen), at); at += i.dataLen + (k < files.length - 1 ? gap : 0); });
  return out;
}

/** Seconds of sound in a WAV file. */
export const wavSeconds = (b: Uint8Array): number => { const i = wavInfo(b); return i ? i.dataLen / (i.rate * i.channels * (i.bits / 8)) : 0; };

/** The chapter list for an audiobook: "0:00 Chapter 1" per line (YouTube and most players read it). */
export function chapterMarks(chapters: { title: string; seconds: number }[], pause = 0.6): string {
  let t = 0;
  return chapters.map((c) => { const line = `${clockOf(t)} ${c.title}`; t += c.seconds + pause; return line; }).join('\n');
}
const clockOf = (sec: number) => { const s = Math.max(0, Math.floor(sec)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; };

// ── Stories written by the chat model ──────────────────────────────────────

export function storyPrompt(o: { idea: string; speakers: number; length: 'short' | 'medium' | 'long'; language?: string }): string {
  const lines = o.length === 'short' ? '8 to 12' : o.length === 'long' ? '30 to 45' : '15 to 25';
  return `Write a short audio drama script from this idea: ${o.idea.trim()}

Rules:
- First line: CAST: then every speaker as Name=female, Name=male or Name=any, separated by commas. Include a Narrator if the story needs one.
- Then ${lines} lines. Every line starts with the speaker's name and a colon, like "Ana: Did you hear that?". Use about ${Math.max(1, o.speakers)} speakers besides the narrator.
- Lines are spoken aloud: no stage directions in brackets except these tags, used sparingly: [pause], [whisper], [shout], [laugh], [sigh], [happy], [sad], [scared], [normal].
- No headings, no markdown, no notes before or after the script.${o.language ? `\n- Write it in ${o.language}.` : ''}`;
}

/** The "CAST: Ana=female, Leo=male" line → names and genders; the script is the rest. */
export function parseCast(text: string): { cast: Record<string, 'f' | 'm' | 'any'>; script: string } {
  const cast: Record<string, 'f' | 'm' | 'any'> = {};
  const rest: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/^\s*[*_#>-]+\s*/, '').replace(/\*\*/g, '').trim();
    const m = /^cast\s*:\s*(.+)$/i.exec(line);
    if (m) {
      for (const p of m[1].split(/[,;]/)) {
        const [name, g = ''] = p.split(/[=(]/).map((x) => x.replace(/\)$/, '').trim());
        if (name) cast[name] = /^f|wom|girl|fem/i.test(g) ? 'f' : /^m|man|boy|male/i.test(g) ? 'm' : 'any';
      }
      continue;
    }
    if (/^```/.test(line)) continue;
    rest.push(line);
  }
  return { cast, script: rest.join('\n').trim() };
}

/**
 * A voice for each speaker: a different one each where there are enough, matching women and men where
 * the voices say who they are; the narrator gets `narrator` (the voice in use) when given.
 */
export function castVoices(speakers: string[], genders: Record<string, 'f' | 'm' | 'any'>, options: VoiceOption[], o: { narrator?: string } = {}): Record<string, string> {
  const pool = options.filter((x) => x.ready);
  const out: Record<string, string> = {};
  if (!pool.length) return out;
  const used = new Set<string>();
  const lc = Object.fromEntries(Object.entries(genders).map(([k, v]) => [k.toLowerCase(), v]));
  const order = [...speakers].sort((a, b) => Number(/narrat/i.test(b)) - Number(/narrat/i.test(a)));
  for (const s of order) {
    if (/narrat/i.test(s) && o.narrator && pool.some((p) => p.id === o.narrator)) { out[s] = o.narrator; used.add(o.narrator); continue; }
    const g = lc[s.toLowerCase()] ?? 'any';
    const fits = (p: VoiceOption) => g === 'any' || !traitsOf(p).gender || traitsOf(p).gender === g;
    const pick = pool.find((p) => !used.has(p.id) && fits(p) && traitsOf(p).gender === (g === 'any' ? traitsOf(p).gender : g))
      ?? pool.find((p) => !used.has(p.id) && fits(p)) ?? pool.find((p) => !used.has(p.id)) ?? pool[order.indexOf(s) % pool.length];
    out[s] = pick.id; used.add(pick.id);
  }
  return out;
}

// ── Who said what (speaker turns) ──────────────────────────────────────────

export interface SpeakerTurn { start: number; end: number; speaker: number }

/** sherpa-onnx-offline-speaker-diarization's lines ("0.031 -- 8.536 speaker_01") → turns. */
export function parseTurns(out: string): SpeakerTurn[] {
  const turns: SpeakerTurn[] = [];
  for (const m of out.matchAll(/^\s*(\d+(?:\.\d+)?)\s*--\s*(\d+(?:\.\d+)?)\s+speaker_(\d+)\s*$/gm)) turns.push({ start: Number(m[1]), end: Number(m[2]), speaker: Number(m[3]) });
  return turns.sort((a, b) => a.start - b.start);
}

/**
 * The parts to write down when telling speakers apart: one per turn, very short turns joined to the
 * turn before when it's the same speaker (or dropped into it when under `minSec`), long turns cut into
 * pieces of at most `maxSec` (Whisper hears 30 seconds at a time). Speakers are numbered 1, 2, 3… in
 * the order they first talk.
 */
export function turnParts(turns: SpeakerTurn[], o: { minSec?: number; maxSec?: number } = {}): SpeakerTurn[] {
  const min = o.minSec ?? 0.6, max = o.maxSec ?? 28;
  const merged: SpeakerTurn[] = [];
  for (const t of turns) {
    const last = merged[merged.length - 1];
    if (last && (last.speaker === t.speaker && t.start - last.end < 1.5 && t.end - last.start <= max)) { last.end = Math.max(last.end, t.end); continue; }
    if (last && t.end - t.start < min) { last.end = Math.max(last.end, t.end); continue; }
    merged.push({ ...t });
  }
  const order: number[] = [];
  const out: SpeakerTurn[] = [];
  for (const t of merged) {
    if (!order.includes(t.speaker)) order.push(t.speaker);
    const n = order.indexOf(t.speaker) + 1;
    const len = t.end - t.start;
    const pieces = Math.max(1, Math.ceil(len / max));
    for (let i = 0; i < pieces; i++) out.push({ start: round2(t.start + (len / pieces) * i), end: round2(i === pieces - 1 ? t.end : t.start + (len / pieces) * (i + 1)), speaker: n });
  }
  return out;
}

/** A speaker's shown name: the one you gave, else "Speaker 2". */
export const speakerName = (n: number | undefined, names?: Record<string, string>): string => (n ? names?.[String(n)]?.trim() || `Speaker ${n}` : '');

/** Transcript text with who said what: one paragraph per change of speaker, optionally with times. */
export function speakerText(segs: (Segment & { speaker?: number })[], names?: Record<string, string>, times = false): string {
  const out: string[] = [];
  let last: number | undefined = -1;
  for (const s of segs) {
    const t = s.text.trim();
    if (!t) continue;
    if (s.speaker !== last || times) out.push(`${times ? `[${clockOf(s.start)}] ` : ''}${s.speaker ? `${speakerName(s.speaker, names)}: ` : ''}${t}`);
    else out[out.length - 1] += ` ${t}`;
    last = s.speaker;
  }
  return out.join(times ? '\n' : '\n\n');
}

/** Subtitles with the speaker in front (.srt). */
export function toSrtSpeakers(segs: (Segment & { speaker?: number })[], names?: Record<string, string>): string {
  const t = (x: number) => { const ms = Math.round(x * 1000); const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  return segs.filter((s) => s.text.trim()).map((s, i) => `${i + 1}\n${t(s.start)} --> ${t(s.end)}\n${s.speaker ? `${speakerName(s.speaker, names)}: ` : ''}${s.text.trim()}\n`).join('\n');
}

/** Web subtitles (.vtt), with <v Name> voice tags when speakers are known. */
export function toVtt(segs: (Segment & { speaker?: number })[], names?: Record<string, string>): string {
  const t = (x: number) => { const ms = Math.round(x * 1000); const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`; };
  return `WEBVTT\n\n${segs.filter((s) => s.text.trim()).map((s) => `${t(s.start)} --> ${t(s.end)}\n${s.speaker ? `<v ${speakerName(s.speaker, names)}>` : ''}${s.text.trim()}\n`).join('\n')}`;
}

/** The speakers in a transcript, in order, with how long each talked. */
export function speakerStats(segs: (Segment & { speaker?: number })[]): { speaker: number; seconds: number }[] {
  const m = new Map<number, number>();
  for (const s of segs) if (s.speaker) m.set(s.speaker, (m.get(s.speaker) ?? 0) + Math.max(0, s.end - s.start));
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([speaker, seconds]) => ({ speaker, seconds: Math.round(seconds) }));
}

// ── Guided recording (voice cloning) ───────────────────────────────────────

/** Lines to read for a copy of your voice, in a few languages (8 to 12 seconds each, varied sounds). */
export const GUIDED_SCRIPTS: Record<string, string[]> = {
  English: [
    'The quick brown fox jumps over the lazy dog, while a gentle breeze carries the smell of fresh bread across the quiet village square.',
    'On Sunday mornings I like to walk by the river, drink a warm coffee and listen to the birds before the city wakes up.',
    'Please remember to bring your notebook, a pencil and a bottle of water; we will start exactly at nine o’clock.',
  ],
  Portuguese: [
    'Ao domingo de manhã gosto de passear junto ao rio, beber um café quente e ouvir os pássaros antes de a cidade acordar.',
    'Por favor, não se esqueça de trazer o caderno, uma caneta e uma garrafa de água; começamos às nove em ponto.',
  ],
  Spanish: [
    'Los domingos por la mañana me gusta pasear junto al río, tomar un café caliente y escuchar a los pájaros antes de que despierte la ciudad.',
    'Por favor, recuerda traer tu cuaderno, un lápiz y una botella de agua; empezaremos exactamente a las nueve.',
  ],
  French: [
    'Le dimanche matin, j’aime me promener au bord de la rivière, boire un café chaud et écouter les oiseaux avant que la ville ne se réveille.',
  ],
  German: [
    'Am Sonntagmorgen gehe ich gern am Fluss spazieren, trinke einen warmen Kaffee und höre den Vögeln zu, bevor die Stadt erwacht.',
  ],
};

/** Plain advice while recording, from the mic level (0…1) and the seconds so far. */
export function recordingTip(level: number, secs: number): string {
  if (secs < 1.2) return 'Start reading whenever you are ready.';
  if (level > 0.85) return 'A little too loud: move back from the mic.';
  if (level > 0 && level < 0.03) return 'Too quiet: move closer to the mic or speak up.';
  if (secs < 5) return 'Good. Keep reading at your normal pace.';
  if (secs <= 15) return 'That’s enough sound. Stop when you finish the sentence.';
  return 'Long enough: press Stop. Lotus keeps the best part.';
}

// ── Voice engines (one list) ───────────────────────────────────────────────

export interface EngineFacts { gpu: string; vramGb: number; ramGb: number; os: string }

export interface VoiceEngineInfo {
  id: string;
  name: string;
  goodAt: string;
  languages: string;
  clones: boolean;
  /** Graphics card memory it wants, GB (0 = runs on the processor). */
  vramGb: number;
  licence: string;
  how: 'built-in' | 'one-click' | 'separate app' | 'system';
}

export const VOICE_ENGINES: VoiceEngineInfo[] = [
  { id: 'kokoro', name: 'Kokoro', goodAt: 'The most natural built-in voices; 28 English speakers', languages: 'English', clones: false, vramGb: 0, licence: 'Apache-2.0', how: 'built-in' },
  { id: 'piper', name: 'Piper', goodAt: 'Tiny, instant voices in many languages; fine on old laptops', languages: '20+ languages', clones: false, vramGb: 0, licence: 'Varies by voice', how: 'built-in' },
  { id: 'pocket-tts', name: 'PocketTTS', goodAt: 'Copies a voice from a few seconds, small and fast', languages: 'English', clones: true, vramGb: 0, licence: 'MIT code, CC-BY-4.0 weights', how: 'built-in' },
  { id: 'zipvoice', name: 'ZipVoice', goodAt: 'Copies a voice from a recording and its words', languages: 'English, Chinese', clones: true, vramGb: 0, licence: 'Apache-2.0', how: 'built-in' },
  { id: 'zonos3-mini', name: 'ZONOS3-Mini', goodAt: '27 ready voices and copied voices that speak 40+ languages; its Portuguese is Brazilian', languages: '40+ languages', clones: true, vramGb: 2, licence: 'Apache-2.0 weights, MIT code', how: 'built-in' },
  { id: 'gptsovits', name: 'GPT-SoVITS', goodAt: 'The most natural copied voices; one voice in five languages', languages: 'English, Chinese, Japanese, Korean, Cantonese', clones: true, vramGb: 4, licence: 'MIT', how: 'one-click' },
  { id: 'voicebox', name: 'Voicebox', goodAt: 'Qwen3-TTS, Chatterbox and voices designed from words, in its own app', languages: '23 languages', clones: true, vramGb: 6, licence: 'MIT (app); each model its own', how: 'separate app' },
  { id: 'system', name: 'Your computer’s voice', goodAt: 'Always there as a backup, no download', languages: 'Your system’s', clones: false, vramGb: 0, licence: 'Part of your system', how: 'system' },
];

/** Whether an engine fits this PC, in plain words. */
export function engineFit(e: VoiceEngineInfo, pc: EngineFacts | null): { fits: 'yes' | 'slow' | 'no'; note: string } {
  if (e.id === 'zonos3-mini' && pc && pc.os !== 'windows') return { fits: 'no', note: 'Lotus runs ZONOS3 on Windows PCs only for now.' };
  if (e.id === 'gptsovits' && pc && pc.os !== 'windows') return { fits: 'slow', note: 'Set it up yourself on a Mac or Linux (Lotus installs it on Windows).' };
  if (!e.vramGb) return { fits: 'yes', note: 'Runs on the processor; fine on any PC.' };
  if (!pc) return { fits: 'yes', note: `Best with a graphics card (about ${e.vramGb} GB).` };
  const vram = pc.gpu === 'apple' ? pc.vramGb * 0.6 : pc.gpu === 'none' ? 0 : pc.vramGb;
  if (vram >= e.vramGb) return { fits: 'yes', note: `Fits your graphics card (${Math.round(pc.vramGb)} GB).` };
  if (pc.ramGb >= 16) return { fits: 'slow', note: 'Runs on the processor here: works, but slowly.' };
  return { fits: 'no', note: `Wants a graphics card with about ${e.vramGb} GB; this PC may struggle.` };
}

/** Which engine a voice model belongs to (for the "in use" mark). */
export function engineOf(model: string, title = ''): string {
  if (model === 'gptsovits') return 'gptsovits';
  if (model === 'pocket-tts' || model === 'zipvoice' || model === 'kokoro') return model;
  return /piper/i.test(title) || model.startsWith('piper') ? 'piper' : /kokoro/i.test(title) ? 'kokoro' : model;
}

/** Joins speech spans closer than `join` seconds, so music ducks once over a run of lines. */
export function duckSpans(spans: { start: number; end: number }[], join = 0.8): { start: number; end: number }[] {
  const s = [...spans].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const p of s) { const last = out[out.length - 1]; if (last && p.start - last.end < join) last.end = Math.max(last.end, p.end); else out.push({ ...p }); }
  return out;
}
