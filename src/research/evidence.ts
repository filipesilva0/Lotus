// 0.37: the academic side of Research, like Consensus but on the user's own computer.
// What kind of study each paper is, how many people it studied, how much its result should weigh,
// and how the papers together answer a yes/no question (the meter and verdict at the top of the report).
// Plain functions with no network, so they are tested directly.

import type { Consensus, Source, Stance, StudyType } from './types';

export const STUDY_LABEL: Record<StudyType, string> = {
  'meta-analysis': 'Meta-analysis',
  'systematic-review': 'Systematic review',
  rct: 'Randomised trial',
  observational: 'Observational study',
  review: 'Review',
  'case-report': 'Case report',
  animal: 'Animal study',
  lab: 'Lab study',
  other: 'Study',
};

/** What each kind of study tells, in a sentence, for the badge's tooltip. */
export const STUDY_HINT: Record<StudyType, string> = {
  'meta-analysis': 'Pools the numbers of many studies: the strongest kind of evidence.',
  'systematic-review': 'Finds and weighs every study on the question by a fixed method.',
  rct: 'People are put into groups by chance, so the result is likely caused by the treatment.',
  observational: 'Watches people without changing anything: shows links, not always causes.',
  review: 'An expert\'s summary of other papers, without a fixed method.',
  'case-report': 'One or a few patients: an early signal, not proof.',
  animal: 'Done in animals: results often don\'t carry over to people.',
  lab: 'Done on cells in a dish: an early clue, far from people.',
  other: 'A study that isn\'t one of the usual medical kinds (for example a technical paper or a model).',
};

/** How much one paper of each kind counts towards the verdict. */
export const STUDY_WEIGHT: Record<StudyType, number> = {
  'meta-analysis': 1, 'systematic-review': 0.9, rct: 0.8, observational: 0.55, review: 0.45, other: 0.45, 'case-report': 0.25, animal: 0.2, lab: 0.15,
};

const ANIMAL = /\b(mice|mouse|murine|rats?|rodents?|zebrafish|drosophila|primates?|macaques?|pigs?|piglets|rabbits?|canine|dogs|in vivo|animal models?)\b/i;
const HUMAN = /\b(patients?|participants?|humans?|adults?|children|adolescents?|women|men|volunteers?|subjects|individuals|people|students|cohort)\b/i;

/** The kind of study, from the library's publication types first, then the title, then the abstract. */
export function studyTypeOf(s: Pick<Source, 'title' | 'abstract' | 'pubTypes'>): StudyType {
  const types = (s.pubTypes ?? []).join(' | ');
  const title = s.title;
  const head = `${title} ${s.abstract.slice(0, 600)}`;
  const has = (re: RegExp) => re.test(types) || re.test(title);
  if (has(/meta[- ]?analy/i)) return 'meta-analysis';
  if (has(/systematic (literature )?review|umbrella review|scoping review|cochrane/i)) return 'systematic-review';
  if (/meta[- ]?analy/i.test(head)) return 'meta-analysis';
  if (/systematic (literature )?review/i.test(head)) return 'systematic-review';
  if (has(/randomi[sz]ed|controlled (clinical )?trial|\brct\b|clinical ?trial/i) || /\b(randomi[sz]ed|randomly (assigned|allocated)|placebo[- ]controlled|double[- ]blind)\b/i.test(head)) return 'rct';
  if (has(/case reports?|case series/i)) return 'case-report';
  if (/\b(in vitro|cell lines?|cultured (cells|neurons)|organoids?)\b/i.test(head) && !HUMAN.test(head)) return 'lab';
  if (ANIMAL.test(head) && !HUMAN.test(head.replace(/animal models?/gi, ''))) return 'animal';
  if (/\b(cohort|prospective|retrospective|longitudinal|cross[- ]sectional|case[- ]control|observational|population[- ]based|registry)\b/i.test(head)) return 'observational';
  if (has(/\breview\b/i) || /^(a |an )?(narrative |critical |brief )?review\b/i.test(title)) return 'review';
  return 'other';
}

const PEOPLE = 'participants|patients|subjects|adults|children|adolescents|women|men|individuals|volunteers|people|persons|students|infants|older adults|athletes|respondents|cases';

/** People studied, when the abstract writes the number ("n = 1,204", "312 adults"). Reviews: everyone pooled. */
export function sampleSizeOf(text: string): number | undefined {
  const nums: number[] = [];
  const add = (raw: string) => { const n = Number(raw.replace(/[,\s]/g, '')); if (n >= 2 && n < 50_000_000) nums.push(n); };
  for (const m of text.matchAll(/\b[nN]\s*=\s*(\d{1,3}(?:[,\s]\d{3})+|\d+)/g)) add(m[1]);
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,3}(?:,\\d{3})+|\\d+)\\s+(?:[a-z-]+\\s+){0,2}(?:${PEOPLE})\\b`, 'gi'))) add(m[1]);
  return nums.length ? Math.max(...nums) : undefined;
}

/** For reviews: how many studies they pooled ("23 studies", "12 randomised trials"). */
export function studiesOf(text: string): number | undefined {
  const m = /\b(\d{1,4})\s+(?:[a-z-]+\s+){0,2}(?:studies|trials|rcts|articles|papers|cohorts)\b/i.exec(text);
  const n = m ? Number(m[1]) : NaN;
  return n >= 2 && n < 5000 ? n : undefined;
}

/**
 * True when a number the model gave is really written in the text, so a small model can't invent a
 * sample size. Accepts "1,204", "1 204" and "1204" for 1204.
 */
export function numberInText(n: number, text: string): boolean {
  const plain = String(n);
  const grouped = n.toLocaleString('en-US');
  return new RegExp(`(^|[^\\d.,])(${plain}|${grouped.replace(/,/g, '[,\\s]')})(?![\\d]|[.,]\\d)`).test(text);
}

const WH = /^(what|how|why|which|who|whom|whose|when|where|o que|oque|que|como|porque|porquê|por que|qual|quais|quem|quando|onde|quanto|quantos|quantas|qué|cómo|cuál|cuáles|quién|cuándo|dónde|cuánto|quoi|comment|pourquoi|quel|quelle|quels|quelles|qui|quand|où|combien|was|wie|warum|welche|welcher|wer|wann|wo|cosa|come|perché|quale|chi|quando|dove)\b/;

/**
 * Questions with a yes/no answer get the meter: they open with a yes/no verb (English, Portuguese,
 * Spanish, French, German, Italian), or end with "?" without a "what/how/why..." word or a comparison
 * ("A creatina melhora a memória?").
 */
export function isYesNo(question: string): boolean {
  const q = question.trim().toLowerCase().replace(/^[¿¡"'«\s]+/, '');
  if (WH.test(q) || /\b(vs\.?|versus|compare|comparar|comparison)\b/.test(q)) return false;
  return /^(is|are|does|do|did|can|could|should|will|would|has|have|was|were|may|might|must)\b/.test(q)
    || /^(é|será|serão|são|pode|podem|há|existe|existem|faz|fazem|deve|devem|tem|têm|ajuda|ajudam|causa|causam)\b/.test(q)
    || /^(es|son|puede|pueden|hay|existe|hace|hacen|debe|tiene|ayuda|causa)\b/.test(q)
    || /^(est-ce|peut-on|faut-il|y a-t-il)\b/.test(q)
    || /^(ist|sind|kann|können|hilft|macht|gibt es|sollte)\b/.test(q)
    || /^(è|sono|può|possono|c'è|esiste)\b/.test(q)
    || /\?\s*$/.test(q);
}

/** How much one paper counts: kind of study, where it was published, how cited, how on-topic. */
export function weightOf(s: Source): number {
  const type = STUDY_WEIGHT[s.studyType ?? 'other'];
  const cred = s.credibility === 'high' ? 1 : s.credibility === 'medium' ? 0.9 : s.credibility === 'preprint' ? 0.7 : 0.8;
  const cites = 1 + Math.min(0.5, Math.log10(1 + (s.citations ?? 0)) / 6);
  const size = s.sampleSize ? 1 + Math.min(0.25, Math.log10(s.sampleSize) / 20) : 1;
  const rel = (s.relevance ?? 3) / 5;
  return type * cred * cites * size * rel;
}

const STANCES: Stance[] = ['yes', 'possibly', 'mixed', 'no'];

/** The meter and verdict for a yes/no question; null when fewer than three papers answered it. */
export function consensusOf(sources: Source[]): Consensus | null {
  const used = sources.filter((s) => !s.rejected && s.stance && (s.relevance ?? 3) >= 3);
  if (used.length < 3) return null;
  const counts = { yes: 0, possibly: 0, mixed: 0, no: 0 } as Record<Stance, number>;
  const w = { yes: 0, possibly: 0, mixed: 0, no: 0 } as Record<Stance, number>;
  for (const s of used) { counts[s.stance!]++; w[s.stance!] += weightOf(s); }
  const total = STANCES.reduce((n, k) => n + w[k], 0) || 1;
  const shares = Object.fromEntries(STANCES.map((k) => [k, w[k] / total])) as Record<Stance, number>;
  const yes = shares.yes + shares.possibly * 0.5, no = shares.no;
  const verdict = shares.yes >= 0.6 ? 'Most of the evidence says yes.'
    : yes >= 0.6 ? 'The evidence leans towards yes, with some doubts.'
    : no >= 0.6 ? 'Most of the evidence says no.'
    : no >= 0.45 && no > yes ? 'The evidence leans towards no.'
    : 'The evidence is mixed: studies disagree.';
  const kinds = used.map((s) => s.studyType ?? 'other');
  const pooled = kinds.filter((k) => k === 'meta-analysis' || k === 'systematic-review').length;
  const trials = kinds.filter((k) => k === 'rct').length;
  const early = kinds.filter((k) => k === 'animal' || k === 'lab' || k === 'case-report').length;
  const preprints = used.filter((s) => s.credibility === 'preprint').length;
  const [strength, strengthWhy]: [Consensus['strength'], string] =
    pooled >= 1 && (pooled + trials) >= 2 ? ['strong', `${plural(pooled, 'review')} that pooled many studies${trials ? ` and ${plural(trials, 'randomised trial')}` : ''}.`]
    : trials >= 2 || pooled >= 1 ? ['moderate', pooled ? 'One review that pooled studies, little else that is strong.' : `${plural(trials, 'randomised trial')}, no review that pooled them yet.`]
    : early > used.length / 2 ? ['early', 'Mostly animal, lab or single-patient studies: early clues, not proof for people.']
    : ['limited', preprints > used.length / 2 ? 'Mostly papers not yet checked by other scientists (preprints).' : 'Mostly observational or smaller studies: they show links, not always causes.'];
  return { counts, shares, verdict, strength, strengthWhy };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const STANCE_LABEL: Record<Stance, string> = { yes: 'Yes', possibly: 'Possibly', mixed: 'Mixed', no: 'No' };
export const STRENGTH_LABEL: Record<Consensus['strength'], string> = { strong: 'Strong evidence', moderate: 'Moderate evidence', limited: 'Limited evidence', early: 'Early evidence' };

/** The "Evidence at a glance" part of the report, in Markdown (also what Copy and Save .md give). */
export function glanceMarkdown(c: Consensus | null, refs: Source[]): string {
  const read = refs.filter((s) => s.fullText === 'read').length;
  const lines = ['## Evidence at a glance', ''];
  if (c) {
    const parts = STANCES.filter((k) => c.counts[k]).map((k) => `${STANCE_LABEL[k]} ${Math.round(c.shares[k] * 100)}% (${plural(c.counts[k], 'paper')})`);
    lines.push(`**${c.verdict}** ${parts.join(' · ')}`, '', `**${STRENGTH_LABEL[c.strength]}.** ${c.strengthWhy}`, '');
  }
  const byType = new Map<StudyType, number>();
  refs.forEach((s) => byType.set(s.studyType ?? 'other', (byType.get(s.studyType ?? 'other') ?? 0) + 1));
  const kinds = [...byType.entries()].sort((a, b) => STUDY_WEIGHT[b[0]] - STUDY_WEIGHT[a[0]]).map(([k, n]) => `${n} ${STUDY_LABEL[k].toLowerCase()}${n === 1 ? '' : 's'}`);
  lines.push(`From ${plural(refs.length, 'paper')}: ${kinds.join(', ')}. Read in full: ${read} (the ones free to read); the rest from their abstracts.`);
  return lines.join('\n');
}

const cell = (t: string) => t.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();

/** One row per paper: what it is, who was studied, what it found, its answer. Strongest first. */
export function evidenceTable(refs: Source[], yesNo: boolean): string {
  const rows = refs.map((s, i) => ({ s, n: i + 1 })).sort((a, b) => weightOf(b.s) - weightOf(a.s));
  const head = yesNo ? '| # | Study | Kind | Who and how many | Finding | Answer |\n|---|---|---|---|---|---|' : '| # | Study | Kind | Who and how many | Finding |\n|---|---|---|---|---|';
  return ['## Evidence table', '', head, ...rows.map(({ s, n }) => {
    const who = [s.population, s.sampleSize ? `n = ${s.sampleSize.toLocaleString('en-US')}` : '', s.studies ? `${s.studies} studies` : ''].filter(Boolean).join(', ') || '–';
    const study = `${s.authors[0]?.split(' ').pop() ?? 'Unknown'}${s.authors.length > 1 ? ' et al.' : ''} ${s.year ?? ''}${s.citations ? `, cited ${s.citations.toLocaleString('en-US')}×` : ''}`;
    const finding = `${s.finding || s.abstract.slice(0, 160)}${s.caveat ? ` *(${s.caveat})*` : ''}${s.fullText === 'read' ? ' (full text)' : ''}`;
    return `| [${n}] | ${cell(study)} | ${STUDY_LABEL[s.studyType ?? 'other']} | ${cell(who)} | ${cell(finding)} |${yesNo ? ` ${s.stance ? STANCE_LABEL[s.stance] : '–'} |` : ''}`;
  })].join('\n');
}

/** Two copies of the same paper from different libraries become one, keeping what each knew. */
export function mergeSources(a: Source, b: Source): Source {
  const longer = (x?: string, y?: string) => ((y?.length ?? 0) > (x?.length ?? 0) ? y : x);
  const pubTypes = [...new Set([...(a.pubTypes ?? []), ...(b.pubTypes ?? [])])];
  const m: Source = {
    ...a,
    abstract: longer(a.abstract, b.abstract) ?? '',
    doi: a.doi ?? b.doi,
    year: a.year ?? b.year,
    authors: a.authors.length ? a.authors : b.authors,
    citations: Math.max(a.citations ?? 0, b.citations ?? 0) || undefined,
    influential: Math.max(a.influential ?? 0, b.influential ?? 0) || undefined,
    venue: a.venue ?? b.venue,
    pubTypes: pubTypes.length ? pubTypes : undefined,
    pmcid: a.pmcid ?? b.pmcid,
    arxivId: a.arxivId ?? b.arxivId,
    oaUrl: a.oaUrl ?? b.oaUrl,
    // The better-rated home wins (a PubMed record over an OpenAlex copy of it).
    credibility: rank(b.credibility) > rank(a.credibility) ? b.credibility : a.credibility,
  };
  return { ...m, studyType: studyTypeOf(m), sampleSize: a.sampleSize ?? b.sampleSize ?? sampleSizeOf(m.abstract), studies: a.studies ?? b.studies };
}
const rank = (c: Source['credibility']) => ({ high: 3, medium: 2, preprint: 1, unknown: 0 })[c];

/** Fills the study facts the libraries didn't give, from the title and abstract. */
export function enrich(s: Source): Source {
  const type = studyTypeOf(s);
  return { ...s, studyType: type, sampleSize: s.sampleSize ?? sampleSizeOf(s.abstract), studies: s.studies ?? (type === 'meta-analysis' || type === 'systematic-review' ? studiesOf(s.abstract) : undefined) };
}
