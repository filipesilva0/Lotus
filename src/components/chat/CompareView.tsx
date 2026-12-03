// 0.29.0 Compare: the answers from two or three models next to each other, under one message. Keep
// the best one (the others stay as its other versions), or read the reply one model combined from them.
import React, { useState } from 'react';
import { AlertCircle, Check, Clock, Cloud, Copy, EyeOff, Loader2, Merge, Monitor } from 'lucide-react';
import type { ChatMessage } from '../../types/lotus';
import { blindLabel, type AnswerStatus, type CompareAnswer } from '../../chat/compare';
import { MarkdownLite } from '../../lib/markdownLite';
import { copyText } from '../../lib/copyText';
import { Btn, IconBtn, cx } from '../common/ui';

const STATUS: Record<AnswerStatus, string> = {
  waiting: 'Waiting its turn', loading: 'Loading', thinking: 'Thinking', writing: 'Writing',
  done: 'Done', error: 'Didn’t answer', stopped: 'Stopped',
};

const StatusLine: React.FC<{ status: AnswerStatus; note?: string; error?: string; tps?: number; ms?: number }> = ({ status, note, error, tps, ms }) => (
  <p className={cx('flex items-center gap-1 text-[12px]', status === 'error' ? 'text-[var(--c-red)]' : 'text-[var(--color-text-muted)]')} role={status === 'error' ? 'alert' : undefined}>
    {status === 'waiting' ? <Clock className="w-3 h-3 shrink-0" /> : status === 'error' ? <AlertCircle className="w-3 h-3 shrink-0" /> : status === 'done' ? <Check className="w-3 h-3 shrink-0 text-[var(--c-green)]" /> : status === 'stopped' ? null : <Loader2 className="w-3 h-3 shrink-0 animate-spin" />}
    <span className="truncate">{status === 'error' && error ? error : note ?? STATUS[status]}{status === 'done' && (tps || ms) ? ` · ${[tps ? `${tps} tok/s` : '', ms ? `${(ms / 1000).toFixed(1)} s` : ''].filter(Boolean).join(' · ')}` : ''}</span>
  </p>
);

const Where: React.FC<{ remote: boolean; where: string }> = ({ remote, where }) => (
  <span className={cx('inline-flex items-center gap-1 text-[12px] font-normal', remote ? 'text-[var(--c-orange)]' : 'text-[var(--color-text-muted)]')}>
    {remote ? <Cloud className="w-3 h-3" aria-hidden="true" /> : <Monitor className="w-3 h-3" aria-hidden="true" />}{where}
  </span>
);

/** `hidden`: the blind test's letter ("Answer B"); then the name, place, speed and error text stay hidden until one is kept. */
const AnswerCard: React.FC<{ a: CompareAnswer; n: number; canKeep: boolean; onKeep: () => void; hidden?: string }> = ({ a, n, canKeep, onKeep, hidden }) => {
  const [copied, setCopied] = useState(false);
  const live = a.status === 'loading' || a.status === 'thinking' || a.status === 'writing';
  const name = hidden ?? a.label;
  return (
    <section aria-label={hidden ?? `Answer ${n}: ${a.label}`} className="min-w-0 flex flex-col rounded-[12px] bg-[var(--color-bg-sidebar)] shadow-[0_0_0_0.5px_var(--sep)]">
      <header className="px-3 pt-2.5 pb-1.5 border-b border-[var(--sep)]">
        <p className="flex items-baseline gap-2 min-w-0"><span className="text-[13px] font-semibold truncate">{name}</span>{!hidden && <Where remote={a.remote} where={a.where} />}</p>
        <StatusLine status={a.status} note={a.note} error={hidden ? undefined : a.error} tps={!hidden && a.tokensPerSec && a.tokensPerSec < 2000 ? a.tokensPerSec : undefined} ms={hidden ? undefined : a.durationMs} />
      </header>
      <div className="selectable flex-1 px-3 py-2 text-[14px] leading-relaxed max-h-[460px] overflow-y-auto">
        {a.content ? <MarkdownLite text={a.content} onDark={false} /> : <p className={cx('text-[13px] text-[var(--color-text-muted)]', live && 'animate-pulse')}>{a.status === 'waiting' ? 'Waiting for its turn on this PC…' : live ? `${name} is ${a.status === 'thinking' ? 'thinking' : 'reading your message'}…` : 'No answer.'}</p>}
      </div>
      <footer className="px-2 py-1.5 flex items-center gap-1 border-t border-[var(--sep)]">
        <Btn size="sm" variant="secondary" disabled={!canKeep || a.status !== 'done'} icon={<Check className="w-3.5 h-3.5" />} onClick={onKeep}>Keep This One</Btn>
        <IconBtn label={copied ? 'Copied' : 'Copy'} className="!w-6 !h-6 ml-auto" disabled={!a.content} onClick={() => void copyText(a.content).then((ok) => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500); } })}>
          {copied ? <Check className="w-3.5 h-3.5 text-[var(--c-green)]" /> : <Copy className="w-3.5 h-3.5" />}
        </IconBtn>
      </footer>
    </section>
  );
};

export const CompareView: React.FC<{ m: ChatMessage; canKeep: boolean; onKeep: (choice: number | 'combined') => void }> = ({ m, canKeep, onKeep }) => {
  const c = m.compare!;
  const cols = c.answers.length >= 3 ? 'md:grid-cols-3' : 'md:grid-cols-2';
  const [showAnswers, setShowAnswers] = useState(true);
  const comb = c.combine;
  const done = c.answers.filter((a) => a.status === 'done').length;
  return (
    <div className="w-full space-y-2">
      {c.how && !c.blind && <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">{c.how}</p>}
      {c.blind && <p className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-muted)] leading-snug"><EyeOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />Blind test: the names stay hidden until you keep the better answer. Your pick counts on the scoreboard in Models.</p>}
      {comb && (
        <section aria-label="Combined reply" className="rounded-[12px] bg-[var(--color-bg-sidebar)] shadow-[0_0_0_1px_var(--color-accent-vibrant)]">
          <header className="px-3.5 pt-2.5 pb-1.5 flex items-center gap-2 border-b border-[var(--sep)]">
            <Merge className="w-4 h-4 text-[var(--color-accent-vibrant)] shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-semibold">Combined reply <span className="font-normal text-[var(--color-text-muted)]">by {comb.label}{done ? ` from ${done} answers` : ''}</span></span>
              <StatusLine status={comb.status} error={comb.error} note={comb.status === 'waiting' ? 'Starts when the answers are in' : undefined} />
            </span>
            <Btn size="sm" variant="primary" disabled={!canKeep || comb.status !== 'done'} icon={<Check className="w-3.5 h-3.5" />} onClick={() => onKeep('combined')}>Keep</Btn>
          </header>
          <div className="selectable px-3.5 py-2.5 text-[14px] leading-relaxed">
            {m.content ? <MarkdownLite text={m.content} onDark={false} /> : <p className="text-[13px] text-[var(--color-text-muted)]">{comb.status === 'error' || comb.status === 'stopped' ? 'No combined reply.' : 'The combined reply appears here once the answers are in.'}</p>}
          </div>
        </section>
      )}
      {comb && (
        <button type="button" aria-expanded={showAnswers} onClick={() => setShowAnswers((v) => !v)} className="text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]">
          {showAnswers ? 'Hide' : 'Show'} the {c.answers.length} answers it was made from
        </button>
      )}
      {showAnswers && (
        <div className={cx('grid grid-cols-1 gap-2.5', cols)}>
          {(c.blind?.order.length === c.answers.length ? c.blind.order : c.answers.map((_, i) => i)).map((i, k) => {
            const a = c.answers[i];
            return <AnswerCard key={`${a.key}-${i}`} a={a} n={k + 1} canKeep={canKeep} onKeep={() => onKeep(i)} hidden={c.blind ? blindLabel(c.blind.order, i) : undefined} />;
          })}
        </div>
      )}
    </div>
  );
};
