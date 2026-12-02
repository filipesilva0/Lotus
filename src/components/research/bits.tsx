import React, { useState } from 'react';
import { X } from 'lucide-react';
import { Credibility, Phase, RepoId, Stance, StudyType } from '../../research/types';
import { REPO_INFO } from '../../research/repos';
import { STANCE_LABEL, STUDY_HINT, STUDY_LABEL } from '../../research/evidence';
import { cx } from '../common/ui';

const CRED: Record<Credibility, { label: string; cls: string; tip: string }> = {
  high: { label: 'High', cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300', tip: 'Government, university, major publisher or PubMed-indexed' },
  medium: { label: 'Medium', cls: 'bg-sky-500/12 text-sky-700 dark:text-sky-300', tip: 'Recognised scholarly index or open-access publisher' },
  preprint: { label: 'Preprint', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', tip: 'Not yet peer reviewed' },
  unknown: { label: 'Unrated', cls: 'bg-black/5 dark:bg-white/10 text-[var(--color-text-muted)]', tip: 'Domain not recognised' },
};

export const CredBadge: React.FC<{ c: Credibility }> = ({ c }) => (
  <span title={CRED[c].tip} className={cx('inline-flex items-center h-[18px] px-1.5 rounded-[6px] text-xs font-semibold', CRED[c].cls)}>{CRED[c].label}</span>
);

// 0.37: the kind of study, coloured by how strong that kind of evidence is.
const STUDY_CLS: Record<StudyType, string> = {
  'meta-analysis': 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  'systematic-review': 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  rct: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
  observational: 'bg-black/5 dark:bg-white/10 text-[var(--color-text-main)]',
  review: 'bg-black/5 dark:bg-white/10 text-[var(--color-text-main)]',
  other: 'bg-black/5 dark:bg-white/10 text-[var(--color-text-muted)]',
  'case-report': 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  animal: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  lab: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
};
export const StudyBadge: React.FC<{ t: StudyType }> = ({ t }) => (
  <span title={STUDY_HINT[t]} className={cx('inline-flex items-center h-[18px] px-1.5 rounded-[6px] text-xs font-semibold', STUDY_CLS[t])}>{STUDY_LABEL[t]}<span className="sr-only">: {STUDY_HINT[t]}</span></span>
);

export const STANCE_COLOR: Record<Stance, string> = { yes: 'var(--c-green)', possibly: 'color-mix(in srgb, var(--c-green) 50%, var(--c-orange))', mixed: 'var(--c-orange)', no: 'var(--c-red)' };
export const StanceBadge: React.FC<{ s: Stance }> = ({ s }) => (
  <span className="inline-flex items-center gap-1 h-[18px] px-1.5 rounded-[6px] text-xs font-semibold bg-black/5 dark:bg-white/10 text-[var(--color-text-main)]" title="How this paper answers the question">
    <span className="w-2 h-2 rounded-full" style={{ background: STANCE_COLOR[s] }} aria-hidden="true" />{STANCE_LABEL[s]}<span className="sr-only"> (its answer to the question)</span>
  </span>
);

export const RepoTag: React.FC<{ repo: RepoId }> = ({ repo }) => (
  <span className="inline-flex items-center h-[18px] px-1.5 rounded-[6px] text-xs font-semibold bg-[var(--color-accent-pastel)] text-[var(--color-accent-vibrant)]">{REPO_INFO[repo].name}</span>
);

const PHASE: Record<Phase, { label: string; cls: string }> = {
  scoping: { label: 'Scoping', cls: 'bg-black/5 dark:bg-white/10 text-[var(--color-text-muted)]' },
  planning: { label: 'Plan ready', cls: 'bg-[var(--color-accent-pastel)] text-[var(--color-accent-vibrant)]' },
  running: { label: 'Researching', cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' },
  synthesizing: { label: 'Writing', cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' },
  done: { label: 'Complete', cls: 'bg-sky-500/12 text-sky-700 dark:text-sky-300' },
  stopped: { label: 'Stopped', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
};
export const PhaseBadge: React.FC<{ phase: Phase; paused?: boolean }> = ({ phase, paused }) => {
  const p = paused && (phase === 'running' || phase === 'synthesizing') ? { label: 'Paused', cls: PHASE.stopped.cls } : PHASE[phase];
  return <span className={cx('inline-flex items-center h-5 px-2 rounded-[6px] text-xs font-semibold', p.cls)}>{p.label}</span>;
};

/** Type and press Enter (or comma) to add a chip. */
export const ChipInput: React.FC<{ values: string[]; onChange: (v: string[]) => void; placeholder: string; label: string }> = ({ values, onChange, placeholder, label }) => {
  const [draft, setDraft] = useState('');
  const add = () => {
    const parts = draft.split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length) onChange([...new Set([...values, ...parts])]);
    setDraft('');
  };
  return (
    <div className="rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-card)] p-1.5 flex flex-wrap gap-1.5 focus-within:border-[var(--color-accent-vibrant)] focus-within:ring-2 focus-within:ring-[var(--color-accent-vibrant)]/20">
      {values.map((v) => (
        <span key={v} className="inline-flex items-center gap-1 h-6 pl-2 pr-1 rounded-[6px] bg-[var(--color-accent-pastel)] text-[var(--color-accent-vibrant)] text-xs font-semibold">
          {v}
          <button aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))} className="w-4 h-4 rounded-full hover:bg-black/10 flex items-center justify-center"><X className="w-2.5 h-2.5" /></button>
        </span>
      ))}
      <input aria-label={label} value={draft} placeholder={values.length ? '' : placeholder} onChange={(e) => setDraft(e.target.value)} onBlur={add}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } if (e.key === 'Backspace' && !draft && values.length) onChange(values.slice(0, -1)); }}
        className="flex-1 min-w-[90px] h-6 bg-transparent outline-none text-xs text-[var(--color-text-main)] placeholder:text-[var(--color-text-muted)] px-1" />
    </div>
  );
};

export const fmtNum = (n: number) => (n >= 1_000_000 ? `${(n / 1e6).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
export const fmtClock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function fmtEta(ms: number | null): string {
  if (ms === null || !isFinite(ms)) return 'Estimating…';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `~${s}s`;
  const m = Math.round(s / 60);
  return m < 60 ? `~${m} min` : `~${Math.floor(m / 60)}h ${m % 60}m`;
}
