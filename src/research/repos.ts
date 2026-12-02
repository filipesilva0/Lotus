// Connectors for free, keyless academic APIs: titles, abstracts, citation counts, publication types and
// where a free full text is (0.37; research/fulltext.ts reads it).

import { http, timeoutSignal } from '../lib/http';
import { RepoId, Source, Credibility } from './types';
import { enrich } from './evidence';

export interface SearchOpts {
  limit: number;
  yearFrom?: number | null;
  language?: string;
  signal?: AbortSignal;
}

export interface SearchResult {
  repo: RepoId;
  status: number;   // 0 = network failure
  ms: number;
  sources: Source[];
  error?: string;
}

export const REPO_INFO: Record<RepoId, { name: string; blurb: string; host: string }> = {
  arxiv: { name: 'arXiv', blurb: 'Preprints in physics, maths, computer science and more', host: 'export.arxiv.org' },
  pubmed: { name: 'PubMed', blurb: 'Biomedical and life-science literature (NCBI)', host: 'eutils.ncbi.nlm.nih.gov' },
  openalex: { name: 'OpenAlex', blurb: 'Open catalogue of scholarly works across all fields', host: 'api.openalex.org' },
  crossref: { name: 'Crossref', blurb: 'DOI registry: journal articles and conference papers', host: 'api.crossref.org' },
  semanticscholar: { name: 'Semantic Scholar', blurb: '200M+ papers in every field, with citation counts and study types', host: 'api.semanticscholar.org' },
  europepmc: { name: 'Europe PMC', blurb: 'Life sciences and medicine, with free full texts and trial types', host: 'www.ebi.ac.uk' },
};

// ── Credibility ─────────────────────────────────────────────────────────────

const HIGH = [/\.gov(\.|\/|$)/, /\.edu(\.|\/|$)/, /\.ac\.[a-z]{2}(\/|$)/, /nih\.gov/, /nature\.com/, /science\.org/, /thelancet\.com/, /nejm\.org/, /cell\.com/, /ieee\.org/, /acm\.org/, /springer\.com/, /sciencedirect\.com/, /wiley\.com/, /bmj\.com/, /plos\.org/];

export function domainOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

export function rateDomain(domain: string, repo: RepoId): Credibility {
  if (/arxiv\.org|biorxiv\.org|medrxiv\.org|ssrn\.com|researchgate/.test(domain)) return 'preprint';
  if (HIGH.some((re) => re.test(domain)) || repo === 'pubmed') return 'high';
  if (/europepmc\.org/.test(domain)) return 'high';
  if (/doi\.org|openalex\.org|crossref\.org|semanticscholar\.org|jstor\.org|tandfonline\.com|sagepub\.com|mdpi\.com|frontiersin\.org/.test(domain)) return 'medium';
  return 'unknown';
}

// ── Tiny XML helpers (no DOMParser, so this also runs in tests) ─────────────

const decode = (s: string) =>
  s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const first = (xml: string, tag: string) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decode(m[1]) : '';
};
const all = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => m[1]);
const year = (s?: string | number | null) => { const m = /(19|20)\d{2}/.exec(String(s ?? '')); return m ? Number(m[0]) : undefined; };

/** `landing` is the publisher's page when known: doi.org links say nothing about who published the paper. */
function make(p: Omit<Source, 'id' | 'domain' | 'credibility'>, landing?: string): Source {
  const domain = domainOf(landing || p.url);
  // Leave out what a library didn't say, so merging two copies of a paper keeps the other's facts.
  const clean = Object.fromEntries(Object.entries(p).filter(([k, v]) => v !== undefined && (k === 'abstract' || v !== '') && !(k === 'pubTypes' && Array.isArray(v) && !v.length))) as typeof p;
  return enrich({ ...clean, id: `${p.repo}:${p.doi || p.url}`, domain, credibility: rateDomain(domain, p.repo) });
}
const pmc = (v?: string | number | null) => (v ? (String(v).toUpperCase().startsWith('PMC') ? String(v).toUpperCase() : `PMC${v}`) : undefined);
/** "http://arxiv.org/abs/2401.01234v2" → "2401.01234v2". */
export const arxivIdOf = (url: string) => /arxiv\.org\/(?:abs|pdf|html)\/([^?#\s]+?)(?:\.pdf)?$/.exec(url)?.[1];

// ── arXiv ───────────────────────────────────────────────────────────────────

export function parseArxiv(xml: string): Source[] {
  return all(xml, 'entry').map((e) => {
    const url = first(e, 'id');
    const doi = first(e, 'arxiv:doi') || undefined;
    return make({
      repo: 'arxiv', title: first(e, 'title'), authors: all(e, 'author').map((a) => first(a, 'name')),
      year: year(first(e, 'published')), url, doi, abstract: first(e, 'summary'), arxivId: arxivIdOf(url),
      venue: first(e, 'arxiv:journal_ref') || undefined,
    });
  }).filter((s) => s.title && s.url);
}

// ── PubMed (esearch → efetch) ───────────────────────────────────────────────

export function parsePubmed(xml: string): Source[] {
  return all(xml, 'PubmedArticle').map((a) => {
    const pmid = first(a, 'PMID');
    const doi = [...a.matchAll(/<ArticleId IdType="doi">([^<]+)</g)].map((m) => m[1])[0];
    const abstract = all(a, 'AbstractText').map((t) => decode(t)).join(' ');
    const authors = all(a, 'Author').map((x) => `${first(x, 'ForeName')} ${first(x, 'LastName')}`.trim()).filter(Boolean);
    const pmcid = [...a.matchAll(/<ArticleId IdType="pmc">([^<]+)</g)].map((m) => m[1])[0];
    return make({
      repo: 'pubmed', title: first(a, 'ArticleTitle'), authors, year: year(first(a, 'PubDate')),
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`, doi, abstract, pmcid: pmc(pmcid),
      pubTypes: all(a, 'PublicationType').map(decode), venue: first(a, 'Title') || undefined,
    });
  }).filter((s) => s.title && s.abstract);
}

// ── OpenAlex ────────────────────────────────────────────────────────────────

function openAlexAbstract(idx?: Record<string, number[]>): string {
  if (!idx) return '';
  const words: string[] = [];
  for (const [w, pos] of Object.entries(idx)) pos.forEach((p) => (words[p] = w));
  return words.filter(Boolean).join(' ');
}

export function parseOpenAlex(json: any): Source[] {
  return (json?.results ?? []).map((w: any) => {
    const doi = w.doi ? String(w.doi).replace('https://doi.org/', '') : undefined;
    const url = w.doi || w.primary_location?.landing_page_url || w.id;
    const oa = w.best_oa_location?.landing_page_url || w.open_access?.oa_url;
    return make({
      repo: 'openalex', title: w.title ?? w.display_name ?? '', authors: (w.authorships ?? []).map((a: any) => a.author?.display_name).filter(Boolean),
      year: w.publication_year, url, doi, abstract: openAlexAbstract(w.abstract_inverted_index),
      citations: typeof w.cited_by_count === 'number' ? w.cited_by_count : undefined,
      venue: w.primary_location?.source?.display_name ?? undefined,
      pubTypes: [w.type, w.type_crossref].filter((t: unknown) => typeof t === 'string' && t !== 'article' && t !== 'journal-article'),
      pmcid: pmc(String(w.ids?.pmcid ?? '').split('/').pop() || undefined), arxivId: oa ? arxivIdOf(oa) : undefined, oaUrl: oa || undefined,
    }, w.primary_location?.landing_page_url);
  }).filter((s: Source) => s.title && s.url);
}

// ── Crossref ────────────────────────────────────────────────────────────────

export function parseCrossref(json: any): Source[] {
  return (json?.message?.items ?? []).map((i: any) => {
    const doi = i.DOI as string | undefined;
    return make({
      repo: 'crossref', title: (i.title?.[0] ?? '').toString(), authors: (i.author ?? []).map((a: any) => `${a.given ?? ''} ${a.family ?? ''}`.trim()),
      year: i.issued?.['date-parts']?.[0]?.[0], url: i.URL || (doi ? `https://doi.org/${doi}` : ''), doi, abstract: decode(i.abstract ?? ''),
      citations: typeof i['is-referenced-by-count'] === 'number' ? i['is-referenced-by-count'] : undefined, venue: i['container-title']?.[0],
    }, i.resource?.primary?.URL);
  }).filter((s: Source) => s.title && s.url);
}

// ── Semantic Scholar (0.37) ─────────────────────────────────────────────────

export const S2_FIELDS = 'title,abstract,year,authors,citationCount,influentialCitationCount,venue,publicationTypes,openAccessPdf,externalIds,tldr,url';

export function parseSemanticScholar(json: any): Source[] {
  return (json?.data ?? []).map((w: any) => {
    const ids = w.externalIds ?? {};
    const doi = ids.DOI ? String(ids.DOI) : undefined;
    const abstract = String(w.abstract ?? '') || (w.tldr?.text ? `(Short summary) ${w.tldr.text}` : '');
    const url = doi ? `https://doi.org/${doi}` : w.url || `https://www.semanticscholar.org/paper/${w.paperId}`;
    return make({
      repo: 'semanticscholar', title: String(w.title ?? ''), authors: (w.authors ?? []).map((a: any) => a?.name).filter(Boolean),
      year: w.year ?? undefined, url, doi, abstract,
      citations: typeof w.citationCount === 'number' ? w.citationCount : undefined,
      influential: typeof w.influentialCitationCount === 'number' ? w.influentialCitationCount : undefined,
      venue: w.venue || undefined, pubTypes: Array.isArray(w.publicationTypes) ? w.publicationTypes.map(String) : undefined,
      pmcid: pmc(ids.PubMedCentral), arxivId: ids.ArXiv ? String(ids.ArXiv) : undefined, oaUrl: w.openAccessPdf?.url || undefined,
    }, doi ? undefined : 'https://www.semanticscholar.org/');
  }).filter((s: Source) => s.title && s.url);
}

// ── Europe PMC (0.37) ───────────────────────────────────────────────────────

export function parseEuropePmc(json: any): Source[] {
  return (json?.resultList?.result ?? []).map((r: any) => {
    const doi = r.doi ? String(r.doi) : undefined;
    const url = r.pmid ? `https://europepmc.org/article/MED/${r.pmid}` : r.pmcid ? `https://europepmc.org/article/PMC/${r.pmcid}` : doi ? `https://doi.org/${doi}` : '';
    const authors = (r.authorList?.author ?? []).map((a: any) => a.fullName || `${a.firstName ?? ''} ${a.lastName ?? ''}`.trim()).filter(Boolean);
    const types = r.pubTypeList?.pubType;
    return make({
      repo: 'europepmc', title: decode(String(r.title ?? '')).replace(/\.$/, ''), authors: authors.length ? authors : String(r.authorString ?? '').split(/,\s*/).filter(Boolean),
      year: year(r.pubYear), url, doi, abstract: decode(String(r.abstractText ?? '')),
      citations: typeof r.citedByCount === 'number' ? r.citedByCount : undefined,
      venue: r.journalInfo?.journal?.title ?? r.journalTitle ?? undefined,
      pubTypes: Array.isArray(types) ? types.map(String) : types ? [String(types)] : undefined,
      pmcid: r.isOpenAccess === 'Y' || r.inPMC === 'Y' ? pmc(r.pmcid) : undefined,
    });
  }).filter((s: Source) => s.title && s.url);
}

// ── Search dispatch ─────────────────────────────────────────────────────────

// Be a good API citizen: arXiv asks for at most one request per 3 s, NCBI allows ~3/s without a key.
// All agents share these queues, so parallel agents cannot burst past the limits.
// Semantic Scholar's keyless pool allows about one request a second; Europe PMC asks for gentle use.
const MIN_GAP_MS: Record<string, number> = { 'export.arxiv.org': 3100, 'arxiv.org': 3100, 'eutils.ncbi.nlm.nih.gov': 400, 'api.openalex.org': 120, 'api.crossref.org': 120, 'api.semanticscholar.org': 1100, 'www.ebi.ac.uk': 150 };
export const rateLimit = { enabled: true };
const nextFree = new Map<string, number>();

async function throttle(host: string, signal?: AbortSignal): Promise<void> {
  if (!rateLimit.enabled) return;
  const slot = Math.max(Date.now(), nextFree.get(host) ?? 0);
  nextFree.set(host, slot + (MIN_GAP_MS[host] ?? 0));
  const wait = slot - Date.now();
  if (wait <= 0) return;
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, wait);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

export async function get(url: string, signal?: AbortSignal): Promise<{ res: Response | null; ms: number }> {
  const t0 = performance.now();
  // A busy library (Semantic Scholar's shared pool says 429) gets two more tries, a few seconds apart.
  for (let attempt = 0; ; attempt++) {
    await throttle(new URL(url).host, signal);
    try {
      const res = await http(url, { signal: timeoutSignal(25_000, signal), headers: { Accept: '*/*' } });
      if (res.status === 429 && attempt < 2 && !signal?.aborted) { await new Promise((r) => setTimeout(r, 2500 * (attempt + 1))); continue; }
      return { res, ms: Math.round(performance.now() - t0) };
    } catch {
      return { res: null, ms: Math.round(performance.now() - t0) };
    }
  }
}

export async function searchRepo(repo: RepoId, query: string, o: SearchOpts): Promise<SearchResult> {
  const q = encodeURIComponent(query);
  let ms = 0, status = 0;
  try {
    if (repo === 'arxiv') {
      const { res, ms: m } = await get(`https://export.arxiv.org/api/query?search_query=all:${q}&start=0&max_results=${o.limit}&sortBy=relevance`, o.signal);
      ms = m; if (!res) return { repo, status: 0, ms, sources: [], error: 'Network error' };
      status = res.status; if (!res.ok) return { repo, status, ms, sources: [], error: `HTTP ${status}` };
      return { repo, status, ms, sources: parseArxiv(await res.text()) };
    }
    if (repo === 'pubmed') {
      const lang = o.language ? `+AND+${encodeURIComponent(o.language)}[la]` : '';
      const date = o.yearFrom ? `&mindate=${o.yearFrom}&maxdate=3000&datetype=pdat` : '';
      const s = await get(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&retmode=json&retmax=${o.limit}&term=${q}${lang}${date}`, o.signal);
      ms = s.ms; if (!s.res) return { repo, status: 0, ms, sources: [], error: 'Network error' };
      status = s.res.status; if (!s.res.ok) return { repo, status, ms, sources: [], error: `HTTP ${status}` };
      const ids: string[] = (await s.res.json())?.esearchresult?.idlist ?? [];
      if (!ids.length) return { repo, status, ms, sources: [] };
      const f = await get(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&retmode=xml&id=${ids.join(',')}`, o.signal);
      ms += f.ms; if (!f.res || !f.res.ok) return { repo, status: f.res?.status ?? 0, ms, sources: [], error: 'Could not fetch abstracts' };
      return { repo, status: f.res.status, ms, sources: parsePubmed(await f.res.text()) };
    }
    if (repo === 'openalex') {
      const filters = [o.yearFrom ? `from_publication_date:${o.yearFrom}-01-01` : '', o.language ? `language:${o.language}` : '', 'has_abstract:true'].filter(Boolean).join(',');
      const { res, ms: m } = await get(`https://api.openalex.org/works?search=${q}&per-page=${o.limit}&filter=${filters}`, o.signal);
      ms = m; if (!res) return { repo, status: 0, ms, sources: [], error: 'Network error' };
      status = res.status; if (!res.ok) return { repo, status, ms, sources: [], error: `HTTP ${status}` };
      return { repo, status, ms, sources: parseOpenAlex(await res.json()) };
    }
    if (repo === 'semanticscholar') {
      const yr = o.yearFrom ? `&year=${o.yearFrom}-` : '';
      const { res, ms: m } = await get(`https://api.semanticscholar.org/graph/v1/paper/search?query=${q}&limit=${o.limit}${yr}&fields=${S2_FIELDS}`, o.signal);
      ms = m; if (!res) return { repo, status: 0, ms, sources: [], error: 'Network error' };
      status = res.status; if (!res.ok) return { repo, status, ms, sources: [], error: status === 429 ? 'Busy right now (too many requests); other libraries carry on' : `HTTP ${status}` };
      return { repo, status, ms, sources: parseSemanticScholar(await res.json()) };
    }
    if (repo === 'europepmc') {
      const extra = [o.yearFrom ? `PUB_YEAR:[${o.yearFrom} TO 3000]` : '', o.language ? `LANG:${o.language}` : '', 'HAS_ABSTRACT:y'].filter(Boolean).map((x) => ` AND ${x}`).join('');
      const { res, ms: m } = await get(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(`(${query})${extra}`)}&format=json&resultType=core&pageSize=${o.limit}`, o.signal);
      ms = m; if (!res) return { repo, status: 0, ms, sources: [], error: 'Network error' };
      status = res.status; if (!res.ok) return { repo, status, ms, sources: [], error: `HTTP ${status}` };
      return { repo, status, ms, sources: parseEuropePmc(await res.json()) };
    }
    const filter = o.yearFrom ? `&filter=from-pub-date:${o.yearFrom}` : '';
    const { res, ms: m } = await get(`https://api.crossref.org/works?query=${q}&rows=${o.limit}${filter}&select=DOI,title,author,issued,URL,abstract,resource,is-referenced-by-count,container-title`, o.signal);
    ms = m; if (!res) return { repo, status: 0, ms, sources: [], error: 'Network error' };
    status = res.status; if (!res.ok) return { repo, status, ms, sources: [], error: `HTTP ${status}` };
    return { repo, status, ms, sources: parseCrossref(await res.json()) };
  } catch (e) {
    return { repo, status, ms, sources: [], error: (e as Error).message };
  }
}
