// 0.37 (critique #4 + user: "a super powerful academic research mode, like Consensus AI but better and
// integrated"): Research searches Semantic Scholar and Europe PMC too, knows what kind of study each
// paper is, reads free full texts, and opens the report with a weighted yes/no meter and an evidence table.
import { afterAll, describe, expect, test } from 'bun:test';
import { consensusOf, evidenceTable, glanceMarkdown, isYesNo, mergeSources, numberInText, sampleSizeOf, studiesOf, studyTypeOf, weightOf } from '../../src/research/evidence';
import { DEFAULT_LIMITS, type Project, type Source } from '../../src/research/types';
// These modules reach the network and the chat engine through browser code the core's type check
// leaves out, so they load at run time.
const WIN = { repos: '../../src/research/repos', fulltext: '../../src/research/fulltext', engine: '../../src/research/engine', llm: '../../src/services/llm' };
/* eslint-disable @typescript-eslint/no-explicit-any */
const { parseEuropePmc, parseSemanticScholar, parsePubmed, parseOpenAlex, arxivIdOf, rateLimit } = (await import(WIN.repos)) as any;
const { keyText, sectionsFromArxivHtml, sectionsFromJats } = (await import(WIN.fulltext)) as any;
const { applyFinding, runResearch, RunControl, withGlance } = (await import(WIN.engine)) as any;
const { llm } = (await import(WIN.llm)) as any;

const S2 = { total: 2, data: [
  { paperId: 'a1', externalIds: { DOI: '10.1000/meta.1', PubMedCentral: '7334345' }, title: 'Creatine supplementation and cognition: a systematic review and meta-analysis',
    abstract: 'We pooled 10 randomized controlled trials with 1,204 participants. Creatine improved short-term memory (SMD 0.31).', venue: 'Nutrition Reviews', year: 2023,
    citationCount: 412, influentialCitationCount: 20, publicationTypes: ['Review', 'MetaAnalysis'], openAccessPdf: { url: 'https://x.org/a.pdf' }, authors: [{ name: 'K. Prokopidis' }] },
  { paperId: 'a2', externalIds: { ArXiv: '2401.01234' }, title: 'A model of creatine kinetics', abstract: '', tldr: { text: 'A short summary of a kinetic model.' }, year: 2024, citationCount: 0, authors: [] },
] };
const EPMC = { resultList: { result: [
  { id: '123', source: 'MED', pmid: '123', pmcid: 'PMC999', doi: '10.1000/rct.2', title: 'Creatine in older adults: a randomised trial.', authorString: 'Smith J, Doe A',
    pubYear: '2021', abstractText: '<h4>Methods</h4>In this double-blind trial, 64 older adults were randomly assigned to creatine or placebo.', citedByCount: 37, isOpenAccess: 'Y', inPMC: 'Y',
    journalInfo: { journal: { title: 'J Gerontol' } }, pubTypeList: { pubType: ['Randomized Controlled Trial', 'Journal Article'] } },
] } };

describe('new libraries', () => {
  test('Semantic Scholar: citations, study type, PMC and arXiv ids; a short summary stands in for a missing abstract', () => {
    const [a, b] = parseSemanticScholar(S2) as Source[];
    expect(a).toMatchObject({ repo: 'semanticscholar', doi: '10.1000/meta.1', citations: 412, influential: 20, venue: 'Nutrition Reviews', pmcid: 'PMC7334345', studyType: 'meta-analysis', sampleSize: 1204, studies: 10 });
    expect(b.arxivId).toBe('2401.01234');
    expect(b.abstract).toContain('kinetic model');
  });
  test('Europe PMC: trial type, open full text, citations, tags stripped', () => {
    const [r] = parseEuropePmc(EPMC) as Source[];
    expect(r).toMatchObject({ repo: 'europepmc', title: 'Creatine in older adults: a randomised trial', pmcid: 'PMC999', citations: 37, studyType: 'rct', sampleSize: 64, credibility: 'high', year: 2021 });
    expect(r.abstract).not.toContain('<h4>');
    expect(r.authors).toEqual(['Smith J', 'Doe A']);
  });
  test('PubMed gives publication types and the PMC id; OpenAlex gives citations', () => {
    const xml = '<PubmedArticle><PMID>5</PMID><ArticleTitle>Sleep and memory</ArticleTitle><Abstract><AbstractText>A cohort of 3,500 adults followed for 10 years showed links between sleep and memory decline.</AbstractText></Abstract><PublicationType UI="D1">Journal Article</PublicationType><ArticleId IdType="pmc">PMC42</ArticleId></PubmedArticle>';
    expect(parsePubmed(xml)[0]).toMatchObject({ pmcid: 'PMC42', studyType: 'observational', sampleSize: 3500, pubTypes: ['Journal Article'] });
    const oa = parseOpenAlex({ results: [{ title: 'X', doi: 'https://doi.org/10.1/x', cited_by_count: 9, publication_year: 2020, abstract_inverted_index: { hello: [0] }, ids: { pmcid: 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC77' } }] })[0];
    expect(oa).toMatchObject({ citations: 9, pmcid: 'PMC77' });
    expect(arxivIdOf('http://arxiv.org/abs/2401.01234v2')).toBe('2401.01234v2');
  });
});

describe('what kind of study', () => {
  const t = (title: string, abstract = '', pubTypes?: string[]) => studyTypeOf({ title, abstract, pubTypes });
  test('strongest kind wins, from types, title, then abstract', () => {
    expect(t('Effects of X', '', ['Meta-Analysis'])).toBe('meta-analysis');
    expect(t('X and Y: a systematic review')).toBe('systematic-review');
    expect(t('X in adults', 'Participants were randomly assigned to X or placebo.')).toBe('rct');
    expect(t('X in mice', 'Mice fed X showed lower weight.')).toBe('animal');
    expect(t('Animal models of X in patients', 'We studied 40 patients and compared with animal models.')).not.toBe('animal');
    expect(t('X in HeLa cells', 'In vitro, cell lines exposed to X died.')).toBe('lab');
    expect(t('X and Y', 'A prospective cohort of 12,000 women.')).toBe('observational');
    expect(t('A rare case', '', ['Case Reports'])).toBe('case-report');
    expect(t('Attention is all you need', 'We propose the Transformer.')).toBe('other');
  });
  test('people and studies counted only when written', () => {
    expect(sampleSizeOf('n = 1 204 overall; subgroup n=30')).toBe(1204);
    expect(sampleSizeOf('312 healthy adults took part')).toBe(312);
    expect(sampleSizeOf('Over 3 years, effects grew by 12%.')).toBeUndefined();
    expect(studiesOf('We included 23 randomised trials.')).toBe(23);
    expect(numberInText(1204, 'with 1,204 participants')).toBe(true);
    expect(numberInText(120, 'with 1,204 participants')).toBe(false);
    expect(numberInText(64, '64 older adults')).toBe(true);
  });
  test('yes/no questions in several languages', () => {
    for (const q of ['Does creatine improve memory?', 'A creatina melhora a memória?', 'É seguro tomar creatina?', '¿Puede el café causar arritmias?', 'Is remote work more productive?']) expect(isYesNo(q), q).toBe(true);
    for (const q of ['What are the effects of creatine?', 'How do transformers work?', 'Compare SSRIs and therapy', 'Quais são os efeitos da creatina?', 'SSRIs vs therapy for depression?', 'effects of creatine on memory']) expect(isYesNo(q), q).toBe(false);
  });
});

const src = (id: string, o: Partial<Source>): Source => ({ id, title: id, authors: ['Ana Silva', 'B'], url: `https://x/${id}`, abstract: 'x'.repeat(80), repo: 'pubmed', domain: 'pubmed.ncbi.nlm.nih.gov', credibility: 'high', relevance: 4, ...o });

describe('the verdict', () => {
  test('a meta-analysis outweighs several mouse studies', () => {
    const meta = src('meta', { studyType: 'meta-analysis', stance: 'yes', citations: 400 });
    const mice = ['m1', 'm2', 'm3'].map((id) => src(id, { studyType: 'animal', stance: 'no' }));
    expect(weightOf(meta)).toBeGreaterThan(weightOf(mice[0]) * 3);
    const c = consensusOf([meta, ...mice])!;
    expect(c.counts).toEqual({ yes: 1, possibly: 0, mixed: 0, no: 3 });
    expect(c.shares.yes).toBeGreaterThan(0.5);
    expect(c.verdict).toMatch(/yes/);
  });
  test('strength comes from the kinds of studies; fewer than three answers means no meter', () => {
    const trials = [src('t1', { studyType: 'rct', stance: 'yes' }), src('t2', { studyType: 'rct', stance: 'possibly' }), src('o', { studyType: 'observational', stance: 'yes' })];
    expect(consensusOf(trials)!.strength).toBe('moderate');
    expect(consensusOf([...trials, src('sr', { studyType: 'systematic-review', stance: 'yes' })])!.strength).toBe('strong');
    expect(consensusOf(['a', 'b', 'c'].map((id) => src(id, { studyType: 'animal', stance: 'yes' })))!.strength).toBe('early');
    expect(consensusOf(trials.slice(0, 2))).toBeNull();
    expect(consensusOf([...trials.slice(0, 2), src('x', { studyType: 'rct', stance: 'no', rejected: true })])).toBeNull();
  });
  test('the report opens with the glance, ends with a table strongest first; the title stays on top', () => {
    const refs = [src('animal', { studyType: 'animal', stance: 'no', finding: 'Mice did worse' }), src('meta', { studyType: 'meta-analysis', stance: 'yes', sampleSize: 1204, fullText: 'read', finding: 'Memory improved' })];
    const table = evidenceTable(refs, true);
    expect(table.indexOf('[2]')).toBeLessThan(table.indexOf('[1]'));
    expect(table).toContain('n = 1,204');
    expect(table).toContain('(full text)');
    const glance = glanceMarkdown(consensusOf([...refs, src('t', { studyType: 'rct', stance: 'yes' })]), refs);
    expect(glance).toContain('Read in full: 1');
    const out = withGlance('# Creatine and memory\n\n## Executive summary\nYes [1].', glance);
    expect(out.startsWith('# Creatine and memory\n\n## Evidence at a glance')).toBe(true);
    expect(withGlance('No title here', 'G')).toBe('G\n\nNo title here');
  });
  test('two copies of a paper become one with what both knew', () => {
    const a = src('pubmed:10.1/x', { doi: '10.1/x', pubTypes: ['Journal Article'], pmcid: 'PMC1' });
    const b = src('semanticscholar:10.1/x', { repo: 'semanticscholar', credibility: 'medium', citations: 88, pubTypes: ['MetaAnalysis'], abstract: 'A longer abstract that pools 12 trials with 900 participants.'.padEnd(120, '.') });
    const m = mergeSources(a, b);
    expect(m).toMatchObject({ id: 'pubmed:10.1/x', citations: 88, pmcid: 'PMC1', credibility: 'high', studyType: 'meta-analysis' });
    expect(applyFinding(m, { finding: 'F', relevance: 5, stance: 'yes', sampleSize: 900 }, true)).toMatchObject({ finding: 'F', stance: 'yes', sampleSize: 900, fullText: 'read' });
  });
});

describe('reading whole papers', () => {
  const jats = `<article><front><abstract>A</abstract></front><body>
    <sec><title>Introduction</title><p>Background ${'b'.repeat(200)}</p></sec>
    <sec sec-type="methods"><title>Methods</title><p>We randomised 64 adults.${' m'.repeat(60)}</p><sec><title>Statistics</title><p>Mixed models.</p></sec></sec>
    <sec sec-type="results"><title>Results</title><p>Memory improved by 12% (95% CI 4–20) <xref ref-type="bibr">12</xref>.${' r'.repeat(60)}</p></sec>
    <sec><title>Discussion</title><p>Our findings agree with earlier trials.${' d'.repeat(60)}</p></sec>
  </body><back><ref-list><ref>Ref 1</ref></ref-list></back></article>`;
  test('PubMed Central XML: results first, then discussion and methods; no introduction or references', () => {
    const secs = sectionsFromJats(jats);
    expect(secs.map((s: { title: string }) => s.title)).toEqual(['Introduction', 'Methods', 'Results', 'Discussion']);
    const t = keyText(secs, 3000);
    expect(t.startsWith('Results: Memory improved by 12% (95% CI 4–20)')).toBe(true);
    expect(t.indexOf('Discussion:')).toBeLessThan(t.indexOf('Methods:'));
    expect(t).not.toContain('Background');
    expect(t).not.toContain('Ref 1');
    expect(t).toContain('Mixed models');
  });
  test('arXiv HTML sections', () => {
    const html = `<h1>T</h1><h2 class="ltx_title ltx_title_section">1 Introduction</h2><p>${'i'.repeat(100)}</p><h2 class="ltx_title ltx_title_section">4 Experiments</h2><p>Accuracy reached 91.2% on ImageNet.${' e'.repeat(50)}</p><h2 class="ltx_title ltx_title_section">5 Conclusion</h2><p>It works.${' c'.repeat(50)}</p>`;
    const t = keyText(sectionsFromArxivHtml(html));
    expect(t.startsWith('Results: Accuracy reached 91.2%')).toBe(true);
    expect(t).toContain('Conclusions: It works.');
  });
});

describe('a whole run', () => {
  const realFetch = globalThis.fetch;
  const realOnce = llm.chatOnce, realStream = llm.streamChat;
  afterAll(() => { globalThis.fetch = realFetch; llm.chatOnce = realOnce; llm.streamChat = realStream; rateLimit.enabled = true; });

  test('finds papers in Semantic Scholar and Europe PMC, merges the duplicate, reads the open paper in full, writes the meter', async () => {
    rateLimit.enabled = false;
    const urls: string[] = [];
    const S2B = { data: [...S2.data, { paperId: 'a3', externalIds: { DOI: '10.1000/rct.2' }, title: 'Creatine in older adults: a randomised trial', abstract: 'Duplicate of the Europe PMC record with 64 older adults randomly assigned.', year: 2021, citationCount: 41, authors: [{ name: 'J Smith' }] },
      { paperId: 'a4', externalIds: { DOI: '10.1000/mice.3' }, title: 'Creatine and memory in mice', abstract: 'Mice given creatine showed no change in maze memory over four weeks of feeding.', year: 2019, citationCount: 3, authors: [{ name: 'M Rato' }] }] };
    globalThis.fetch = (async (input: string | URL) => {
      const u = String(input); urls.push(u);
      const json = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { 'content-type': 'application/json' } });
      if (u.includes('semanticscholar')) return json(S2B);
      if (u.includes('/search?')) return json(EPMC);
      if (u.includes('PMC999/fullTextXML')) return new Response(jats, { status: 200 });
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const jats = `<article><body><sec><title>Results</title><p>Memory scores rose 9% versus placebo in all 64 adults.${' r'.repeat(60)}</p></sec></body></article>`;
    const asked: string[] = [];
    llm.chatOnce = (async (turns: { content: string }[]) => {
      const u = turns[turns.length - 1].content; asked.push(u);
      if (u.includes('"queries"')) return { content: JSON.stringify({ queries: ['creatine memory'], done: false }), promptTokens: 10, evalTokens: 5 };
      if (u.includes('"items"')) {
        const n = (u.match(/^\[\d+\]/gm) ?? []).length;
        return { content: JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ n: i + 1, finding: `Finding ${i + 1}`, relevance: 5, who: 'adults', people: 99999, answer: i === n - 1 ? 'no' : 'yes' })) }), promptTokens: 10, evalTokens: 5 };
      }
      return { content: JSON.stringify({ finding: 'Memory rose 9% in 64 adults (full text).', relevance: 5, who: 'older adults', people: 64, caveat: 'Short follow-up', answer: 'yes' }), promptTokens: 10, evalTokens: 5 };
    });
    llm.streamChat = async function* () { yield '# Creatine and memory\n\n## Executive summary\nYes, modestly [1].'; };

    let p: Project = {
      id: 'p', title: 'Creatine', question: 'Does creatine improve memory?', tags: [], createdAt: 0, updatedAt: 0, phase: 'planning', model: 'm', clarifications: [],
      plan: [{ id: 't', title: 'Memory', objective: 'Effect on memory', questions: ['Does it help?'] }], personas: [{ id: 'x', name: 'Reviewer', role: 'r', focus: 'f' }],
      limits: { ...DEFAULT_LIMITS, repos: { arxiv: false, pubmed: false, openalex: false, crossref: false, semanticscholar: true, europepmc: true }, maxDepth: 1 },
      agents: [], sources: [], queries: [], injected: [], report: '', tokensIn: 0, tokensOut: 0, supervisorCtx: 0, numCtx: 8192, paused: false, progress: 0,
    };
    await runResearch({ get: () => p, patch: (fn: (q: Project) => Project) => { p = fn(p); } }, new RunControl());

    expect(p.error).toBeUndefined();
    expect(p.phase).toBe('done');
    // The trial came from both libraries: one copy, with the higher citation count and the open full text.
    const trial = p.sources.filter((s) => s.title.startsWith('Creatine in older adults'));
    expect(trial.length).toBe(1);
    expect(trial[0]).toMatchObject({ citations: 41, pmcid: 'PMC999', fullText: 'read', sampleSize: 64, caveat: 'Short follow-up', studyType: 'rct' });
    // A number the model made up (99999) is never kept.
    expect(p.sources.some((s) => s.sampleSize === 99999)).toBe(false);
    expect(urls.some((u) => u.includes('fullTextXML'))).toBe(true);
    expect(asked.some((a) => a.includes('Memory scores rose 9%'))).toBe(true);
    expect(p.consensus?.counts.yes).toBeGreaterThanOrEqual(2);
    expect(p.report).toMatch(/^# Creatine and memory\n\n## Evidence at a glance/);
    expect(p.report).toContain('## Evidence table');
    expect(p.report).toContain('## References');
  });
});
