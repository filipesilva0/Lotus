export type RepoId = 'arxiv' | 'pubmed' | 'openalex' | 'crossref' | 'semanticscholar' | 'europepmc';

/**
 * 0.37: what kind of study a paper is, strongest evidence first (research/evidence.ts reads it from the
 * libraries' publication types and the title and abstract).
 */
export type StudyType = 'meta-analysis' | 'systematic-review' | 'rct' | 'observational' | 'review' | 'case-report' | 'animal' | 'lab' | 'other';
/** How a paper answers a yes/no research question, as the Consensus meter counts it. */
export type Stance = 'yes' | 'possibly' | 'mixed' | 'no';
export type Credibility = 'high' | 'medium' | 'preprint' | 'unknown';

export interface Source {
  id: string;
  title: string;
  authors: string[];
  year?: number;
  url: string;
  doi?: string;
  abstract: string;
  repo: RepoId;
  domain: string;
  credibility: Credibility;
  /** Found by this agent, with this query. */
  agentId?: string;
  query?: string;
  /** One-line finding the local model extracted from the abstract. */
  finding?: string;
  /** 1 (off-topic) to 5 (directly answers the question). */
  relevance?: number;
  /** The user unticked this source; it is excluded from the report. */
  rejected?: boolean;
  // 0.37 (academic Research): what the libraries tell about the paper.
  /** Times other papers cited it (the highest count any library gave). */
  citations?: number;
  /** Semantic Scholar's "highly influential" citations. */
  influential?: number;
  /** Journal or conference. */
  venue?: string;
  /** Publication types the library gave ("Randomized Controlled Trial", "Review"...). */
  pubTypes?: string[];
  studyType?: StudyType;
  /** People (or samples) studied, only when the number is written in the paper. */
  sampleSize?: number;
  /** For reviews: how many studies they pooled. */
  studies?: number;
  /** Who was studied, in a few words ("adults over 60"). */
  population?: string;
  /** The paper's answer to a yes/no question. */
  stance?: Stance;
  /** A weakness the reader should know (small sample, no control group...). */
  caveat?: string;
  /** Free full text: PubMed Central id, arXiv id, or an open copy's address. */
  pmcid?: string;
  arxivId?: string;
  oaUrl?: string;
  /** The full text was read ('read'), or could not be ('failed'). Unset: only the abstract. */
  fullText?: 'read' | 'failed';
}

export interface SubTopic { id: string; title: string; objective: string; questions: string[] }
export interface Persona { id: string; name: string; role: string; focus: string }
export interface Clarification { id: string; question: string; why?: string; answer: string }

export interface ResearchLimits {
  repos: Record<RepoId, boolean>;
  maxDepth: number;            // iterations per agent, 1-5
  maxSourcesPerAgent: number;
  parallelAgents: number;
  yearCutoff: number | null;   // ignore papers older than this
  requiredKeywords: string[];  // a source must mention at least one
  excludedDomains: string[];
  language: string;            // '' = any
  /** 0.37: read the whole paper when it is free to read (PubMed Central, arXiv), not only the abstract. */
  readFullText: boolean;
}

export const DEFAULT_LIMITS: ResearchLimits = {
  repos: { arxiv: true, pubmed: true, openalex: true, crossref: false, semanticscholar: true, europepmc: true },
  maxDepth: 2,
  maxSourcesPerAgent: 8,
  parallelAgents: 2,
  yearCutoff: null,
  requiredKeywords: [],
  excludedDomains: [],
  language: '',
  readFullText: true,
};

export interface LogLine { t: number; text: string }

export interface AgentState {
  id: string;
  topicId: string;
  title: string;
  status: 'queued' | 'running' | 'done' | 'error';
  action: string;
  iteration: number;
  log: LogLine[];
  sourceIds: string[];
  tokensIn: number;
  tokensOut: number;
  /** Largest prompt this agent has sent, to show context pressure. */
  ctxPeak: number;
}

export interface QueryLog {
  t: number;
  agentId: string;
  repo: RepoId;
  query: string;
  /** HTTP status, or 0 when the request failed before a response. */
  status: number;
  ms: number;
  count: number;
}

export type Phase = 'scoping' | 'planning' | 'running' | 'synthesizing' | 'done' | 'stopped';

export interface Project {
  id: string;
  title: string;
  question: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  phase: Phase;
  model: string;
  clarifications: Clarification[];
  plan: SubTopic[];
  personas: Persona[];
  limits: ResearchLimits;
  agents: AgentState[];
  sources: Source[];
  queries: QueryLog[];
  injected: string[];
  report: string;
  tokensIn: number;
  tokensOut: number;
  startedAt?: number;
  finishedAt?: number;
  supervisorCtx: number;
  numCtx: number;
  paused: boolean;
  /** Plain-language problem that stopped the run, if any. */
  error?: string;
  /** Progress 0..1 for the ETA. */
  progress: number;
  /** 0.37: the Consensus-style verdict, worked out when the report is written. */
  consensus?: Consensus;
}

/** 0.37: how the papers answer a yes/no question, weighted by how strong each study is. */
export interface Consensus {
  /** Papers that answered, by answer. */
  counts: Record<Stance, number>;
  /** Share of the weight (0..1) behind each answer: a meta-analysis counts more than a mouse study. */
  shares: Record<Stance, number>;
  verdict: string;
  /** How much the answer can be trusted, from the kinds of studies behind it. */
  strength: 'strong' | 'moderate' | 'limited' | 'early';
  strengthWhy: string;
}
