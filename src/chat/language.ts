// 0.35.2: reply in the language of the person's latest message. Souls and instructions are often written in
// English, and small models then drift into English even when the person wrote in Portuguese.

export const LANGUAGE_RULE = '\n\nLanguage: always reply in the same language as the latest message you are answering (Portuguese to Portuguese, Spanish to Spanish, and so on), even when these instructions, your soul or earlier messages are in another language. Match the regional variety too: European Portuguese to someone who writes European Portuguese, Brazilian to Brazilian. Keep the whole reply in that language, not a mix, and name what you save for the user (tasks, reminders, lists, files) in it too. Switch only when the user asks for another language, or a standing instruction names one.';

/**
 * 0.38 (critique #10): "Lembra-me amanhã às 9h de ligar à minha mãe" got a Brazilian reply ("Já agendei esse
 * lembrete para você"). Small models lean Brazilian, so a message that reads as European Portuguese gets a short
 * note naming the forms to use. Spanish and the rest are too close to call from one message, so only Portuguese.
 */
// Words only Portuguese uses (not Spanish, Italian or French), so a Spanish "¿Cómo estás?" is never taken for Portugal.
const PT_ANY = /(^|[^\p{L}])(é|quanto|quanta|qual|quando|onde|não|você|vocês|uma|amanhã|minha|meu|obrigad[oa]|olá|lembra|hoje|também|então|isso|isto|estou|quero|às|ao|pelo|pela|teu|tua|tens|podes|fazer|dizer)(?=$|[^\p{L}])/iu;
const W = (words: string) => new RegExp(`(^|[^\\p{L}])(${words})(?=$|[^\\p{L}])`, 'iu');
const PT_EU: RegExp[] = [
  // Pronoun after the verb with a hyphen: lembra-me, diz-me, ajuda-te, envia-lhe, chama-se.
  /\p{L}{2,}-(me|te|se|lhe|lhes|nos|vos|o|a|os|as|lo|la|los|las)(?=$|[^\p{L}])/iu,
  // "estou a fazer" (Portugal) instead of "estou fazendo" (Brazil).
  /(^|[^\p{L}])(estou|está|estás|estamos|estão|anda|andas|ando|continua|continuo) a \p{L}+(ar|er|ir)(?=$|[^\p{L}])/iu,
  W('telemóvel|telemovel|autocarro|pequeno-almoço|ecrã|casa de banho|comboio|frigorífico|rapariga|miúdo|miúda|fixe|equipa|facto|receção|contacto|registo|utilizador|ficheiro|ficheiros|tu|contigo|teu|tua|teus|tuas|estás|tens|queres|podes|consegues|sabes|vais'),
];
const PT_BR: RegExp[] = [
  W('você|vocês|celular|ônibus|café da manhã|banheiro|geladeira|garota|time|fato|registro|usuário|arquivo|arquivos|aplicativo|a gente|tá|né|pra|pro|tô|cadê'),
  // Pronoun before the verb at the start of a request: "me lembra", "me diz".
  /(^|[.!?]\s*)(me|te|se|lhe|nos) \p{L}+/iu,
  // "estou fazendo" (Brazil).
  /(^|[^\p{L}])(estou|está|estamos|estão|tô|tá|fico|ficou) \p{L}+(ando|endo|indo)(?=$|[^\p{L}])/iu,
];

export type PtVariety = 'pt-PT' | 'pt-BR' | null;

/** Which Portuguese a message is written in, when it shows. The computer's language (`locale`) breaks a tie. */
export function portugueseVariety(text: string, locale = ''): PtVariety {
  if (!PT_ANY.test(text)) return null;
  const eu = PT_EU.filter((re) => re.test(text)).length;
  const br = PT_BR.filter((re) => re.test(text)).length;
  if (eu > br) return 'pt-PT';
  if (br > eu) return 'pt-BR';
  if (/^pt[-_]PT/i.test(locale)) return 'pt-PT';
  if (/^pt[-_]BR/i.test(locale)) return 'pt-BR';
  return null;
}

/** A per-message note on which Portuguese to reply in (empty when it isn't Portuguese or can't tell). */
export function varietyNote(text: string, locale = ''): string {
  const v = portugueseVariety(text, locale);
  if (v === 'pt-PT') return 'The user writes European Portuguese (Portugal). Reply in European Portuguese, never Brazilian: "tu" or no pronoun rather than "você" (unless they use "você"), pronouns after the verb with a hyphen ("lembro-te", "diz-me"), "estou a fazer" not "estou fazendo", and words like telemóvel, ecrã, ficheiro, equipa, pequeno-almoço. Name anything you save (tasks, reminders, lists) in European Portuguese too.';
  if (v === 'pt-BR') return 'The user writes Brazilian Portuguese. Reply in Brazilian Portuguese.';
  return '';
}

/**
 * 0.38 (critique #10): "Just the number" got "22" plus a joke about an orchard. When a message asks for only the
 * answer, a note says the personality and reply style wait this turn.
 */
const ONLY_ANSWER = [
  /\b(just|only) (give me )?(the |a |one )?(number|answer|result|word|name|code|date|time|total|yes or no|value|figure|amount)\b/i,
  /\bno (explanation|explanations|jokes?|commentary|extra text|small talk|chit-?chat)\b/i,
  /\b(answer|reply|respond) (with|in) (one|a single|1) (word|number|line|sentence)\b/i,
  /(^|[^\p{L}])(só|apenas|somente) (o|a|um|uma|me dá o|me dês o|diz-me o|diz o) ?(número|resposta|resultado|valor|total|palavra|nome)(?=$|[^\p{L}])/iu,
  /(^|[^\p{L}])(sem|nada de) (explicações|explicação|piadas|comentários)(?=$|[^\p{L}])/iu,
  /(^|[^\p{L}])(solo|sólo|solamente) (el|la|un|una) (número|respuesta|resultado)(?=$|[^\p{L}])/iu,
  /(^|[^\p{L}])(juste|seulement) (le|la) (nombre|chiffre|réponse|résultat)(?=$|[^\p{L}])/iu,
  /\bnur (die|das) (zahl|antwort|ergebnis)\b/i,
];
export function onlyAnswerNote(text: string): string {
  return ONLY_ANSWER.some((re) => re.test(text))
    ? 'The user asked for only the answer. Reply with exactly that and nothing else: no joke, no comment, no greeting, no follow-up question, whatever your personality or reply style usually does.'
    : '';
}

/** Both notes for a message, joined, for the chat, Work and phone prompts. */
export function replyNotes(text: string, locale = ''): string[] {
  return [varietyNote(text, locale), onlyAnswerNote(text)].filter(Boolean);
}
