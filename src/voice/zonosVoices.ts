// ZONOS3-Mini's default voices (0.43): the clips in gguf/voices of Zyphra/ZONOS3-Mini on Hugging Face,
// each with its reference codes and speaker embedding beside it. Lotus downloads the folder with the
// model and lists these as built-in speakers; the number of a speaker is its place in this list, so
// only add to the end. Pure: shared by the library (the app) and the core.

/** Paths relative to the voices folder, as on Hugging Face (27 voices, 10 languages; checked against the real server on 7 Dec 2026). */
export const ZONOS_VOICE_FILES = [
  'English/Savannah_en-American_F_1.mp3', 'English/Imogen_en-British_F_1.wav', 'English/Rupert_en-British_M_1.wav',
  'English/Cillian_en-Irish_M_1.wav', 'English/Jett_en-energetic_M_1.wav', 'English/Thaddeus_en-announcervoice_M_1.mp3',
  'English/Willow_en-asrm_F_1.wav', 'English/Morgana_en-witch_F_1.mp3', 'English/Sakura_en-anime_F_1.wav',
  'Portuguese/Leonor_pt_F_1.wav', 'Portuguese/Thiago_pt_M_1.wav',
  'Spanish/Ximena_es_F_1.wav', 'Spanish/Rodrigo_es_M_1.wav',
  'French/Gaspard_fr_M_1.mp3',
  'German/Liesel_de_F_1.mp3', 'German/Wolfgang_de_M_1.mp3',
  'Italian/Ginevra_it_F_1.mp3', 'Italian/Lorenzo_it_M_1.mp3',
  'Mandarin Chinese/Meilin_zh-energetic_F_1.wav', 'Mandarin Chinese/Haoran_zh-energetic_M_1.mp3',
  'Korean/Seoyeon_ko_F_1.wav', 'Korean/Minjun_ko_M_1.wav',
  'Hindi/Ananya_hi_F_1.wav', 'Hindi/Arjun_hi_M_1.wav',
  'Telugu/Sravya_te_F_1.wav', 'Telugu/Chaitanya_te_M_1.wav',
  'English/Wyatt_en-American_M_1.ogg',
] as const;

const FOLDER_LANG: Record<string, string> = { English: 'en', Portuguese: 'pt', Spanish: 'es', French: 'fr', German: 'de', Italian: 'it', 'Mandarin Chinese': 'zh', Korean: 'ko', Hindi: 'hi', Telugu: 'te' };
const STYLE: Record<string, string> = { American: 'American', British: 'British', Irish: 'Irish', energetic: 'energetic', announcervoice: 'announcer', asrm: 'soft, ASMR', witch: 'theatrical', anime: 'anime' };

/** The language a default voice speaks, from its folder ("Portuguese/Leonor…" → "pt"). */
export const zonosVoiceLang = (file: string): string => FOLDER_LANG[file.split('/')[0]] ?? 'en';

/** "Portuguese/Leonor_pt_F_1.wav" → "Leonor · Brazilian Portuguese, female". */
export function zonosVoiceName(file: string): string {
  const [folder, name = ''] = file.split('/');
  const parts = name.replace(/\.[a-z0-9]+$/i, '').split('_');
  const style = (parts[1] ?? '').split('-')[1];
  const sex = parts[2] === 'F' ? 'female' : parts[2] === 'M' ? 'male' : '';
  // Its Portuguese is Brazilian (the server's only Portuguese is pt_br): say so, for European listeners.
  const lang = folder === 'Mandarin Chinese' ? 'Mandarin' : folder === 'Portuguese' ? 'Brazilian Portuguese' : folder;
  return `${parts[0]} · ${[style ? `${lang} (${STYLE[style] ?? style})` : lang, sex].filter(Boolean).join(', ')}`;
}

/** The speakers as the library lists them. */
export const ZONOS_SPEAKERS = ZONOS_VOICE_FILES.map((f, id) => ({ id, name: zonosVoiceName(f) }));
