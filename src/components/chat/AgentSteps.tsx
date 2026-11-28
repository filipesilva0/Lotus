// What the agent did for a reply, step by step, with each step's real result (session 15).
// Always visible: a reply can't say it did something without a step here ("no step, no claim").
// A step that needs permission shows what it is about to do with Deny / Allow.

import React, { useEffect, useState } from 'react';
import { describeAllow } from '../../lib/allowRules';
import { AlertCircle, Ban, Check, Circle, ListChecks, Loader2, RotateCcw, ShieldQuestion, Undo2 } from 'lucide-react';
import type { ChatToolCall } from '../../types/lotus';
import { loadMedia, onCoreEvent } from '../../lib/core';
import { Btn, TextArea, cx } from '../common/ui';
import { agentAvailable } from '../../lib/agent';
import { baseName, getCheckpoint, putBack, type Checkpoint } from '../../lib/safety';

const MediaThumb: React.FC<{ path: string; label: string }> = ({ path, label }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let u: string | null = null;
    let live = true;
    loadMedia(path).then((b) => { if (!live) return; u = URL.createObjectURL(b); setUrl(u); }).catch(() => live && setFailed(true));
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [path]);
  if (failed) return <span className="text-[12px] text-[var(--color-text-muted)]">{path.split('/').pop()} is no longer in the Lotus Studio folder.</span>;
  if (!url) return <span className="block w-[200px] h-[200px] rounded-[8px] bg-[var(--hover)] animate-pulse" aria-label={`Loading ${label}`} />;
  return /\.(wav|mp3|ogg|webm|flac)$/i.test(path)
    ? <audio controls src={url} className="w-[260px]" aria-label={label} />
    : <img src={url} alt={label} className="max-w-[280px] max-h-[280px] rounded-[8px] shadow-[0_0_0_0.5px_var(--sep)]" />;
};

/** A step that worked but found nothing (0.20.0): Chat marks it `empty`, the core's steps carry data.empty. */
export const isEmptyStep = (t: ChatToolCall & { data?: Record<string, unknown> }) => t.status === 'done' && (t.empty === true || t.data?.empty === true);

const Icon: React.FC<{ s: ChatToolCall['status']; empty?: boolean }> = ({ s, empty }) => {
  if (s === 'done' && empty) return <Circle className="w-3.5 h-3.5 mt-px shrink-0 text-[var(--color-text-muted)]" aria-label="Nothing found" />;
  if (s === 'running') return <Loader2 className="w-3.5 h-3.5 mt-px animate-spin shrink-0 text-[var(--color-text-muted)]" aria-label="Running" />;
  if (s === 'waiting') return <ShieldQuestion className="w-3.5 h-3.5 mt-px shrink-0 text-[var(--c-orange)]" aria-label="Waiting for you" />;
  if (s === 'error') return <AlertCircle className="w-3.5 h-3.5 mt-px shrink-0 text-[var(--c-red)]" aria-label="Failed" />;
  if (s === 'denied') return <Ban className="w-3.5 h-3.5 mt-px shrink-0 text-[var(--color-text-muted)]" aria-label="Not done" />;
  return <Check className="w-3.5 h-3.5 mt-px shrink-0 text-[var(--c-green)]" aria-label="Done" />;
};

type Decide = (step: ChatToolCall, allow: boolean, always?: boolean, change?: string) => void;
type StepLike = ChatToolCall & { data?: Record<string, unknown> };
/** 0.27: a plan's steps, from the chat's copy (plan) or the core's step (data.plan). */
export const planOfStep = (t: StepLike): string[] => (Array.isArray(t.plan) ? t.plan : Array.isArray(t.data?.plan) ? (t.data!.plan as unknown[]).map(String) : []);
const isPlanAsk = (t: StepLike) => t.status === 'waiting' && (t.planAsk === true || t.data?.planAsk === true);

/** 0.27: the plan an agent wants to follow, waiting for Go Ahead (or changes) before anything changes. */
export const PlanCard: React.FC<{ step: StepLike; onDecide?: Decide }> = ({ step, onDecide }) => {
  const plan = planOfStep(step);
  const [changing, setChanging] = useState(false);
  const [change, setChange] = useState('');
  return (
    <div className="ml-5.5 mt-1.5 rounded-[10px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] px-3.5 py-3 max-w-[520px]" role="group" aria-label="Plan to approve">
      <p className="text-[13px] font-semibold text-[var(--color-text-main)] flex items-center gap-1.5"><ListChecks className="w-4 h-4 text-[var(--color-accent-vibrant)]" aria-hidden="true" />{step.ask ?? 'Here is my plan. Shall I go ahead?'}</p>
      <ol className="mt-2 space-y-1">
        {plan.map((p, i) => (
          <li key={i} className="flex items-start gap-2 text-[13px]">
            <span className="w-5 h-5 shrink-0 rounded-full bg-[var(--hover)] text-[11px] font-semibold inline-flex items-center justify-center tabular-nums">{i + 1}</span>
            <span className="pt-px break-words min-w-0">{p}</span>
          </li>
        ))}
      </ol>
      <p className="text-[12px] text-[var(--color-text-muted)] mt-2">Nothing has been changed yet. You can turn this off in Settings → Tools.</p>
      {onDecide ? (changing ? (
        <div className="mt-2 space-y-2">
          <TextArea autoFocus rows={2} aria-label="What should change in the plan?" placeholder="What should change? For example: only two cities, and skip the slides." value={change} onChange={(e) => setChange(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && change.trim()) { e.preventDefault(); onDecide(step, false, false, change.trim()); } }} className="!text-[13px]" />
          <div className="flex justify-end gap-2">
            <Btn size="sm" variant="ghost" onClick={() => { setChanging(false); setChange(''); }}>Back</Btn>
            <Btn size="sm" variant="primary" disabled={!change.trim()} onClick={() => onDecide(step, false, false, change.trim())}>Send Changes</Btn>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2 mt-2.5">
          <Btn size="sm" variant="ghost" onClick={() => onDecide(step, false)}>No</Btn>
          <Btn size="sm" variant="secondary" onClick={() => setChanging(true)}>Change…</Btn>
          <Btn size="sm" variant="secondary" title="Go ahead, and don’t ask about each step of this job (emptying a file still asks)" onClick={() => onDecide(step, true, true)}>Go Ahead Without Asking</Btn>
          <Btn size="sm" variant="primary" onClick={() => onDecide(step, true)}>Go Ahead</Btn>
        </div>
      )) : <p className="text-[12px] text-[var(--color-text-muted)] mt-1.5">This plan ended without an answer, so nothing was done.</p>}
    </div>
  );
};

/** Tools whose changes a checkpoint can undo. */
const CHANGES_FILES = new Set(['files.write', 'files.edit', 'artifact.write']);

/**
 * 0.27: under a finished reply that changed files: "Lotus kept a copy of N files · Put Back". Putting back
 * can be undone the same way.
 */
export const CheckpointBar: React.FC<{ steps: StepLike[] }> = ({ steps }) => {
  const changed = steps.some((s) => s.tool && CHANGES_FILES.has(s.tool) && s.status === 'done' && !(s.tool === 'artifact.write' && !/^Updated/.test(s.detail ?? '')));
  const runId = steps.find((s) => s.runId)?.runId;
  const [cp, setCp] = useState<Checkpoint | null>(null);
  const [undo, setUndo] = useState<Checkpoint | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!changed || !runId || !agentAvailable()) return;
    let live = true;
    const load = () => getCheckpoint(runId).then(async (c) => { if (!live) return; setCp(c); setUndo(c?.undoId ? await getCheckpoint(c.undoId) : null); }).catch(() => undefined);
    void load();
    const off = onCoreEvent((e) => { const x = e as { type: string; id?: string }; if (x.type === 'checkpoint' && (x.id === runId || x.id === cp?.undoId)) void load(); });
    return () => { live = false; off(); };
  }, [changed, runId]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = cp?.files.filter((f) => !f.skipped) ?? [];
  if (!cp || !files.length) return null;
  const putBackNow = cp.restored && undo && !undo.restored;
  const act = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await putBack(putBackNow ? cp.undoId! : cp.id);
      const n = r.restored + r.removed;
      setMsg(r.skipped.length ? `${n} put back; ${r.skipped.length} couldn’t be (${r.skipped.map((s) => baseName(s.path)).join(', ')}).` : null);
      const c = await getCheckpoint(cp.id);
      setCp(c);
      setUndo(c?.undoId ? await getCheckpoint(c.undoId) : null);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const names = files.map((f) => baseName(f.path));
  const changedNames = files.filter((f) => f.existed).map((f) => baseName(f.path));
  const madeNames = files.filter((f) => !f.existed).map((f) => baseName(f.path));
  const list = (l: string[]) => (l.length <= 2 ? l.join(' and ') : `${l.slice(0, 2).join(', ')} and ${l.length - 2} more`);
  const what = [changedNames.length ? `Lotus kept a copy of ${list(changedNames)} before changing ${changedNames.length === 1 ? 'it' : 'them'}` : '', madeNames.length ? `${changedNames.length ? 'Put Back also removes' : 'Put Back removes'} ${list(madeNames)}, which this job made` : ''].filter(Boolean).join('. ');
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[var(--color-text-muted)]" role="status" aria-label="File checkpoint">
      {putBackNow ? <Undo2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> : <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
      <span className="min-w-0 truncate" title={files.map((f) => f.path).join('\n')}>
        {putBackNow ? `Put back: ${list(names)} ${names.length === 1 ? 'is' : 'are'} as before this job.` : `${what}.`}
      </span>
      <Btn size="sm" variant="ghost" loading={busy} onClick={() => void act()}>{putBackNow ? 'Undo Put Back' : 'Put Back'}</Btn>
      {msg && <span className="text-[var(--c-orange)]">{msg}</span>}
    </div>
  );
};

export const AgentSteps: React.FC<{
  steps: ChatToolCall[];
  /** Allow / Deny for a waiting step (absent when the reply is no longer live). 0.27: a plan's changes come as `change`. */
  onDecide?: Decide;
}> = ({ steps, onDecide }) => {
  if (!steps.length) return null;
  return (
    <ol className="mb-2 space-y-1.5" aria-label="Steps Lotus took">
      {steps.map((t) => (
        <li key={t.id} className="text-[12px]">
          <div className="flex items-start gap-2">
            <Icon s={t.status} empty={isEmptyStep(t)} />
            <span className={cx('min-w-0', t.status === 'denied' && 'text-[var(--color-text-muted)]')}>
              <span className="font-medium">{isPlanAsk(t) ? 'Waiting for your OK on the plan' : t.status === 'waiting' ? 'Needs your permission' : t.label}</span>
              {t.status !== 'waiting' && t.detail && <span className="text-[var(--color-text-muted)]"> · {t.detail}</span>}
            </span>
          </div>
          {isPlanAsk(t) && <PlanCard step={t} onDecide={onDecide} />}
          {t.tool === 'plan.set' && t.status === 'done' && planOfStep(t).length > 0 && (
            <ol className="ml-5.5 mt-1 space-y-0.5 text-[12px] text-[var(--color-text-muted)] list-decimal pl-4" aria-label="The plan">
              {planOfStep(t).map((p, i) => <li key={i}>{p}</li>)}
            </ol>
          )}
          {t.status === 'waiting' && !isPlanAsk(t) && (
            <div className="ml-5.5 mt-1.5 rounded-[8px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] px-3 py-2 max-w-[460px]" role="group" aria-label="Permission request">
              <p className="text-[13px] text-[var(--color-text-main)] break-words">{t.ask ?? t.label}</p>
              <p className="text-[12px] text-[var(--color-text-muted)] mt-0.5">{t.always ? <>Always Allow stops asking for {describeAllow(t.always)}.</> : <>{t.tool}.</>} You can change what needs asking in Settings → Tools.</p>
              {onDecide ? (
                <div className="flex justify-end gap-2 mt-2">
                  <Btn size="sm" variant="secondary" onClick={() => onDecide(t, false)}>Deny</Btn>
                  {t.always && <Btn size="sm" variant="secondary" onClick={() => onDecide(t, true, true)}>Always Allow</Btn>}
                  <Btn size="sm" variant="primary" onClick={() => onDecide(t, true)}>Allow</Btn>
                </div>
              ) : <p className="text-[12px] text-[var(--color-text-muted)] mt-1.5">This request ended without an answer, so nothing was done.</p>}
            </div>
          )}
          {!!t.media?.length && (
            <div className="ml-5.5 mt-1.5 flex flex-wrap gap-2">
              {t.media.map((p) => <MediaThumb key={p} path={p} label={t.detail ?? t.label} />)}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
};

/** Shown under a reply that says Lotus did something no step did. */
export const UnverifiedNote: React.FC<{ items: string[] }> = ({ items }) => (
  <p className="mt-1.5 flex items-start gap-1.5 text-[12px] text-[var(--c-orange)]" role="status">
    <AlertCircle className="w-3.5 h-3.5 mt-px shrink-0" />
    <span>This reply says Lotus did something it didn’t: no step tried to {items.join(' or ')}. Nothing was changed. Ask again, or try a model that supports tools.</span>
  </p>
);
