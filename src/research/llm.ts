// Prompts and tolerant JSON handling for the research pipeline.

import { ChatTurn } from '../services/ollamaService';
import { llm } from '../services/llm';
import { Clarification, Persona, SubTopic, Source, Stance } from './types';
import { numberInText, STUDY_LABEL } from './evidence';

export interface LlmCtx {
  model: string;
  numCtx: number;
  signal?: AbortSignal;
  /** Called after every request with real token counts. */
  onUsage: (promptTokens: number, evalTokens: number) => void;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

/** Pull the first balanced JSON object out of a model reply (handles code fences and chatter). */
export function parseJson<T = any>(text: string): T | null {
  const t = text.replace(/```(?:json)?/gi, '');
  const start = t.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(t.slice(start, i + 1)) as T; } catch { return null; }
    }
  }
  return null;
}

async function askJson<T>(ctx: LlmCtx, system: string, user: string, validate: (j: any) => T | null): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const turns: ChatTurn[] = [
      { role: 'system', content: `${system}\nReply with a single JSON object and nothing else.` },
      { role: 'user', content: attempt ? `${user}\n\nYour previous reply was not valid. Return ONLY the JSON object.` : user },
    ];
    const r = await llm.chatOnce(turns, { model: ctx.model, numCtx: ctx.numCtx, temperature: 0.3, signal: ctx.signal, json: true });
    ctx.onUsage(r.promptTokens, r.evalTokens);
    const ok = validate(parseJson(r.content));
    if (ok) return ok;
  }
  return null;
}

const strs = (v: unknown, max = 8): string[] => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, max) : []);

export async function proposeQuestions(ctx: LlmCtx, topic: string): Promise<Clarification[]> {
  const out = await askJson(ctx,
    'You are a research librarian scoping a literature investigation. Ask 3 to 5 short, specific questions that would narrow the topic: population or domain, time range, study types, outcomes, exclusions. Each question must be answerable in one line.',
    `Research topic: ${topic}\nJSON shape: {"questions":[{"question":"...","why":"one short reason"}]}`,
    (j) => (Array.isArray(j?.questions) && j.questions.length ? j.questions.slice(0, 5).map((q: any) => ({ id: uid(), question: String(q.question ?? q).trim(), why: q.why ? String(q.why) : undefined, answer: '' })).filter((q: Clarification) => q.question) : null));
  return out ?? [
    'Which time period should the research cover (for example, only papers after 2020)?',
    'Which study types or methods matter most (for example, trials, reviews, benchmarks)?',
    'Is there a specific population, domain or application to focus on?',
  ].map((question) => ({ id: uid(), question, answer: '' }));
}

export async function proposePlan(ctx: LlmCtx, topic: string, answers: Clarification[]): Promise<{ title: string; plan: SubTopic[] }> {
  const brief = answers.filter((a) => a.answer.trim()).map((a) => `- ${a.question} ${a.answer}`).join('\n') || '(no extra constraints given)';
  const out = await askJson(ctx,
    'You plan research. Split the topic into 3 or 4 independent sub-topics that can be investigated in parallel. Each has a one-sentence objective and 2 to 4 concrete sub-questions.',
    `Research topic: ${topic}\nScoping answers:\n${brief}\nJSON shape: {"title":"short report title","subtopics":[{"title":"...","objective":"...","questions":["...","..."]}]}`,
    (j) => {
      if (!Array.isArray(j?.subtopics) || !j.subtopics.length) return null;
      const plan: SubTopic[] = j.subtopics.slice(0, 5).map((s: any) => ({ id: uid(), title: String(s.title ?? '').trim(), objective: String(s.objective ?? '').trim(), questions: strs(s.questions, 5) })).filter((s: SubTopic) => s.title);
      return plan.length ? { title: String(j.title ?? topic).slice(0, 120), plan } : null;
    });
  return out ?? { title: topic.slice(0, 120), plan: [{ id: uid(), title: 'Overview', objective: `Summarise what is known about: ${topic}`, questions: [topic] }] };
}

export async function proposePersonas(ctx: LlmCtx, topic: string): Promise<Persona[]> {
  const out = await askJson(ctx,
    'You assemble a panel of 3 to 5 expert personas who will interrogate a research topic from different angles. Always include one sceptical peer reviewer.',
    `Research topic: ${topic}\nJSON shape: {"personas":[{"name":"Role title","role":"one-line background","focus":"what they challenge or look for"}]}`,
    (j) => (Array.isArray(j?.personas) && j.personas.length ? j.personas.slice(0, 5).map((p: any) => ({ id: uid(), name: String(p.name ?? '').trim(), role: String(p.role ?? '').trim(), focus: String(p.focus ?? '').trim() })).filter((p: Persona) => p.name) : null));
  return out ?? [
    { id: uid(), name: 'Domain specialist', role: 'Practitioner with deep field knowledge', focus: 'Accuracy, terminology and what is already established' },
    { id: uid(), name: 'Sceptical peer reviewer', role: 'Reviewer looking for weak evidence', focus: 'Small samples, confounders, overclaiming and conflicts of interest' },
    { id: uid(), name: 'Methodologist', role: 'Statistics and study-design expert', focus: 'Whether the methods support the conclusions' },
  ];
}

export async function proposeQueries(ctx: LlmCtx, a: { topic: SubTopic; question: string; notes: string[]; injected: string[]; iteration: number; tried: string[] }): Promise<{ queries: string[]; done: boolean }> {
  const out = await askJson(ctx,
    'You write search queries for scholarly databases. Use 3 to 6 plain keywords per query (no boolean syntax). Vary the wording. If the notes already answer the sub-questions well, set "done" to true.',
    `Overall topic: ${a.question}\nSub-topic: ${a.topic.title} - ${a.topic.objective}\nSub-questions: ${a.topic.questions.join(' | ')}\nIteration: ${a.iteration}\n` +
    (a.notes.length ? `Findings so far:\n${a.notes.slice(-8).map((n) => `- ${n}`).join('\n')}\n` : 'No findings yet.\n') +
    (a.tried.length ? `Queries already tried (do not repeat): ${a.tried.slice(-8).join(' | ')}\n` : '') +
    (a.injected.length ? `Extra instructions from the user (follow them): ${a.injected.join(' | ')}\n` : '') +
    `JSON shape: {"queries":["...","..."],"done":false}`,
    (j) => { const q = strs(j?.queries, 4); return q.length || j?.done ? { queries: q, done: !!j?.done } : null; });
  return out ?? { queries: [a.iteration === 1 ? `${a.topic.title} ${a.question}`.slice(0, 80) : a.topic.title], done: false };
}

export interface Extracted { finding: string; relevance: number; stance?: Stance; sampleSize?: number; population?: string; caveat?: string }

const STANCE_OK = new Set(['yes', 'possibly', 'mixed', 'no']);
const ANSWER_RULE = 'For "answer", say how this paper answers the research question: "yes", "possibly" (leans yes, weak or partial), "mixed" (some yes, some no), "no", or "n/a" when it doesn\'t answer it.';

/** One extracted item, checked: numbers must be written in the text the model read. */
function checked(it: any, text: string, yesNo: boolean): Extracted {
  const n = Math.round(Number(String(it.people ?? '').replace(/[,\s]/g, '')));
  const answer = String(it.answer ?? '').toLowerCase().trim();
  return {
    finding: String(it.finding ?? '').trim(),
    relevance: Math.max(1, Math.min(5, Math.round(Number(it.relevance) || 3))),
    stance: yesNo && STANCE_OK.has(answer) ? (answer as Stance) : undefined,
    sampleSize: n >= 2 && numberInText(n, text) ? n : undefined,
    population: it.who ? String(it.who).trim().slice(0, 60) || undefined : undefined,
    caveat: it.caveat ? String(it.caveat).trim().slice(0, 120) || undefined : undefined,
  };
}

/** Reads a few abstracts at a time and extracts the finding that matters for the sub-topic. */
export async function extractFindings(ctx: LlmCtx, topic: SubTopic, batch: Source[], q: { question: string; yesNo: boolean } = { question: '', yesNo: false }): Promise<Record<string, Extracted>> {
  const list = batch.map((s, i) => `[${i + 1}] ${s.title} (${s.year ?? 'n.d.'}${s.studyType && s.studyType !== 'other' ? `, ${STUDY_LABEL[s.studyType].toLowerCase()}` : ''})\n${s.abstract.slice(0, 1400)}`).join('\n\n');
  const out = await askJson(ctx,
    'You read paper abstracts for a literature review. For each numbered abstract give ONE finding in under 45 words using only what the abstract states (keep its numbers: effect sizes, percentages, risk ratios), and rate its relevance to the sub-topic from 1 (off topic) to 5 (directly answers it). '
    + '"who": who or what was studied in under 8 words ("adults over 60 with insomnia", "mice", "image classifiers"). "people": how many people or samples, only if the abstract writes the number, else null. "caveat": one weakness a careful reader should know (small sample, no control group, short follow-up, industry funded), or null. '
    + (q.yesNo ? ANSWER_RULE : '') + ' Never add facts that are not in the abstract.',
    `${q.question ? `Research question: ${q.question}\n` : ''}Sub-topic: ${topic.title} - ${topic.objective}\nSub-questions: ${topic.questions.join(' | ')}\n\n${list}\n\nJSON shape: {"items":[{"n":1,"finding":"...","relevance":4,"who":"...","people":120,"caveat":null${q.yesNo ? ',"answer":"yes"' : ''}}]}`,
    (j) => (Array.isArray(j?.items) ? j.items : null));
  const map: Record<string, Extracted> = {};
  (out ?? []).forEach((it: any) => {
    const s = batch[Number(it.n) - 1];
    if (s) map[s.id] = checked(it, s.abstract, q.yesNo);
  });
  return map;
}

/** 0.37: reads one paper's results, discussion and conclusions (the full text) and replaces its finding. */
export async function readPaper(ctx: LlmCtx, topic: SubTopic, s: Source, text: string, q: { question: string; yesNo: boolean }): Promise<Extracted | null> {
  const out = await askJson(ctx,
    'You read the key sections of one scientific paper for a literature review. Give its main finding for the sub-topic in under 60 words, with the numbers the paper reports (effect sizes, confidence intervals, percentages, accuracy). Rate relevance from 1 to 5. '
    + '"who": who or what was studied in under 8 words. "people": how many people or samples were studied, only if the text writes the number, else null. "caveat": the most important limitation, preferring one the authors admit, or null. '
    + (q.yesNo ? ANSWER_RULE : '') + ' Use only the text given.',
    `${q.question ? `Research question: ${q.question}\n` : ''}Sub-topic: ${topic.title} - ${topic.objective}\n\nPaper: ${s.title} (${s.year ?? 'n.d.'})\nAbstract: ${s.abstract.slice(0, 1200)}\n\n${text}\n\nJSON shape: {"finding":"...","relevance":4,"who":"...","people":120,"caveat":"..."${q.yesNo ? ',"answer":"yes"' : ''}}`,
    (j) => (j && typeof j.finding === 'string' && j.finding.trim() ? j : null));
  return out ? checked(out, `${s.abstract}\n${text}`, q.yesNo) : null;
}

const facts = (s: Source) => [
  s.studyType && s.studyType !== 'other' ? STUDY_LABEL[s.studyType].toLowerCase() : '',
  s.sampleSize ? `n=${s.sampleSize}` : '', s.studies ? `${s.studies} studies pooled` : '',
  s.citations ? `cited ${s.citations}x` : '', s.credibility === 'preprint' ? 'preprint, not peer reviewed' : '',
  s.fullText === 'read' ? 'full text read' : '', s.stance ? `answer: ${s.stance}` : '',
].filter(Boolean).join('; ');

export function buildSynthesisPrompt(p: { question: string; clarifications: Clarification[]; plan: SubTopic[]; personas: Persona[]; refs: Source[]; sourcesByTopic: Record<string, number[]>; verdict?: string }): ChatTurn[] {
  const scoped = p.clarifications.filter((c) => c.answer.trim()).map((c) => `- ${c.question} ${c.answer}`).join('\n');
  const line = (n: number) => { const r = p.refs[n - 1]; const f = facts(r); return `[${n}] ${r.title} (${r.year ?? 'n.d.'}${f ? `; ${f}` : ''}): ${r.finding || r.abstract.slice(0, 220)}${r.caveat ? ` Caveat: ${r.caveat}` : ''}`; };
  const notes = p.plan.map((t) => `### ${t.title}\nObjective: ${t.objective}\n${(p.sourcesByTopic[t.id] ?? []).map(line).join('\n') || '(no sources found)'}`).join('\n\n');
  return [
    { role: 'system', content: 'You write a careful literature-review report in Markdown. Use ONLY the numbered evidence provided. Cite with bracketed numbers like [3] right after each claim. '
      + 'Weigh the evidence like a scientist: meta-analyses and systematic reviews count most, then randomised trials, then observational studies; animal, lab and single-case studies are early clues, not proof for people; say so when a claim rests on them. Prefer larger and more cited studies, and name the kind of study when it matters ("a meta-analysis of 23 trials found..."). '
      + 'If the evidence is thin or conflicting, say so plainly. Never invent sources, numbers or quotes. Do not write a reference list or an evidence table; both are added automatically.' },
    { role: 'user', content:
`Research question: ${p.question}
${scoped ? `Scope:\n${scoped}\n` : ''}${p.verdict ? `What the papers say when weighed by study strength (computed by Lotus): ${p.verdict}\n` : ''}
Expert panel to channel in a final "Critical review" section: ${p.personas.map((x) => `${x.name} (${x.focus})`).join('; ')}

Evidence by sub-topic:
${notes}

Write: a title (#), an Executive summary that opens with a direct answer to the research question in one or two sentences, one section per sub-topic, a Critical review (one short paragraph per expert), Limitations, and Open questions.` },
  ];
}
