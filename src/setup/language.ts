// 0.39 (critique #13): the first run never asked your language, so a Portuguese speaker got an English
// voice and dictation that guessed. The welcome screen now asks (pre-filled from the computer's own
// language), and the choice picks the voice, the dictation language and the island's translate target.

export interface SetupLanguage {
  /** BCP 47 tag, e.g. 'pt-PT'. */
  id: string;
  /** Shown in its own language, so people find theirs. */
  name: string;
  /** Settings → whisperLanguage (dictation). */
  whisper: string;
  /** The built-in voice to download and use (library id). */
  voice: string;
}

export const SETUP_LANGUAGES: SetupLanguage[] = [
  { id: 'en-US', name: 'English (US)', whisper: 'English', voice: 'kokoro' },
  { id: 'en-GB', name: 'English (UK)', whisper: 'English', voice: 'kokoro' },
  { id: 'pt-PT', name: 'Português (Portugal)', whisper: 'Portuguese', voice: 'piper-pt-pt-tugao' },
  { id: 'pt-BR', name: 'Português (Brasil)', whisper: 'Portuguese', voice: 'piper-pt-br-faber' },
  { id: 'es-ES', name: 'Español (España)', whisper: 'Spanish', voice: 'piper-es-es-davefx-medium' },
  { id: 'es-MX', name: 'Español (Latinoamérica)', whisper: 'Spanish', voice: 'piper-es-mx-ald-medium' },
  { id: 'fr-FR', name: 'Français', whisper: 'French', voice: 'piper-fr-fr-siwis-medium' },
  { id: 'de-DE', name: 'Deutsch', whisper: 'German', voice: 'piper-de-de-thorsten-medium' },
  { id: 'it-IT', name: 'Italiano', whisper: 'Italian', voice: 'piper-it-it-paola-medium' },
  { id: 'nl-NL', name: 'Nederlands', whisper: 'Dutch', voice: 'piper-nl-nl-pim-medium' },
  { id: 'pl-PL', name: 'Polski', whisper: 'Polish', voice: 'piper-pl-pl-gosia-medium' },
  { id: 'ru-RU', name: 'Русский', whisper: 'Russian', voice: 'piper-ru-ru-irina-medium' },
  { id: 'uk-UA', name: 'Українська', whisper: 'Ukrainian', voice: 'piper-uk-ua-ukrainian-tts-medium' },
  { id: 'tr-TR', name: 'Türkçe', whisper: 'Turkish', voice: 'piper-tr-tr-dfki-medium' },
  { id: 'ar', name: 'العربية', whisper: 'Arabic', voice: 'piper-ar-jo-kareem-medium' },
  { id: 'hi-IN', name: 'हिन्दी', whisper: 'Hindi', voice: 'piper-hi-in-priyamvada-medium' },
  { id: 'zh-CN', name: '中文', whisper: 'Chinese', voice: 'piper-zh-cn-huayan-medium' },
];

/** The closest language to the computer's own (`navigator.language`), English (US) when none is close. */
export function guessLanguage(locale: string | undefined): SetupLanguage {
  const l = (locale || '').replace('_', '-').toLowerCase();
  const exact = SETUP_LANGUAGES.find((x) => x.id.toLowerCase() === l);
  if (exact) return exact;
  const base = l.split('-')[0];
  // Spanish outside Spain, and Portuguese outside Portugal and Brazil, lean to the closer variety.
  if (base === 'es') return SETUP_LANGUAGES.find((x) => x.id === 'es-MX')!;
  if (base === 'pt') return SETUP_LANGUAGES.find((x) => x.id === (/-(ao|mz|cv|gw|st|tl|mo)$/.test(l) ? 'pt-PT' : 'pt-BR'))!;
  return SETUP_LANGUAGES.find((x) => x.id.toLowerCase().split('-')[0] === base) ?? SETUP_LANGUAGES[0];
}

/** English name of the language, for the island's "translate to" (it takes names, e.g. "Portuguese"). */
export const translateName = (l: SetupLanguage) => l.whisper;
