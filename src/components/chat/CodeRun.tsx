// 0.33: the Run button under code in chat. The code runs in Lotus's locked box (core/src/sandbox.ts): its
// own empty folder, offline unless you allow it, no other programs, a time limit. The output shows right
// below, with everything the code made, changed, read or was refused.

import React, { useEffect, useState } from 'react';
import { AlertTriangle, FolderOpen, Globe, Loader2, Play, ShieldCheck, Square } from 'lucide-react';
import { rpc } from '../../lib/core';
import { agentAvailable } from '../../lib/agent';
import { revealPath } from '../../lib/open';
import { uid } from '../../lib/persist';
import { cx } from '../common/ui';

type Lang = 'javascript' | 'typescript' | 'python' | 'shell' | 'powershell';
interface Touched { path: string; change: 'created' | 'changed' | 'deleted' | 'read' | 'blocked'; bytes?: number; why?: string }
interface Result { ok: boolean; exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; summary: string; touched: Touched[]; offline: boolean; dir?: string; folder: string }

const TAGS: Record<string, Lang> = { js: 'javascript', javascript: 'javascript', node: 'javascript', mjs: 'javascript', jsx: 'javascript', ts: 'typescript', typescript: 'typescript', tsx: 'typescript', py: 'python', python: 'python', python3: 'python', sh: 'shell', bash: 'shell', zsh: 'shell', shell: 'shell', ps1: 'powershell', powershell: 'powershell', pwsh: 'powershell' };
export const runnableLang = (tag: string): Lang | null => TAGS[tag.trim().toLowerCase()] ?? null;
const UNBOXED = (l: Lang) => l === 'shell' || l === 'powershell';

let langs: Promise<{ lang: Lang; available: boolean }[]> | null = null;
const availableLangs = () => (langs ??= rpc<{ lang: Lang; available: boolean }[]>('code_langs').catch(() => { langs = null; return []; }));

const VERB: Record<Touched['change'], string> = { created: 'Made', changed: 'Changed', deleted: 'Deleted', read: 'Read', blocked: 'Refused' };

export const CodeRun: React.FC<{ lang: string; code: string; onDark?: boolean }> = ({ lang: tag, code, onDark }) => {
  const lang = runnableLang(tag);
  const [avail, setAvail] = useState<boolean | null>(null);
  const [state, setState] = useState<'idle' | 'confirm' | 'running'>('idle');
  const [online, setOnline] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [err, setErr] = useState('');
  const [runId, setRunId] = useState('');
  useEffect(() => { if (lang && agentAvailable()) void availableLangs().then((l) => setAvail(l.find((x) => x.lang === lang)?.available ?? false)); }, [lang]);
  if (!lang || !agentAvailable() || avail === null) return null;

  const go = async () => {
    const id = uid('code');
    setRunId(id); setState('running'); setErr(''); setRes(null);
    try { setRes(await rpc<Result>('code_run', { code, lang, online, runId: id })); }
    catch (e) { setErr((e as Error).message); }
    finally { setState('idle'); }
  };
  const muted = onDark ? 'text-white/70' : 'text-[var(--color-text-muted)]';
  const btn = 'h-6 px-2 rounded-[5px] text-[12px] inline-flex items-center gap-1 shadow-[0_0_0_0.5px_var(--sep)] bg-[var(--color-bg-card)] hover:bg-[var(--hover)] disabled:opacity-50';

  return (
    <div className="-mt-1 mb-2">
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        {!avail
          ? <span className={muted}>{lang === 'python' ? 'Install Python 3 (python.org) to run this here.' : `${tag} can't run on this computer.`}</span>
          : state === 'running'
            ? <><span className={cx('inline-flex items-center gap-1', muted)}><Loader2 className="w-3 h-3 animate-spin" />Running in the locked box…</span>
              <button type="button" className={btn} onClick={() => void rpc('code_stop', { runId })}><Square className="w-3 h-3" fill="currentColor" />Stop</button></>
            : state === 'confirm'
              ? <><span className="inline-flex items-center gap-1 text-[var(--c-orange)]"><AlertTriangle className="w-3.5 h-3.5" />{tag} runs as a normal program on your computer, outside the locked box.</span>
                <button type="button" className={btn} onClick={() => void go()}>Run anyway</button>
                <button type="button" className={btn} onClick={() => setState('idle')}>Cancel</button></>
              : <>
                <button type="button" className={btn} onClick={() => (UNBOXED(lang) ? setState('confirm') : void go())}><Play className="w-3 h-3" />{res ? 'Run again' : 'Run'}</button>
                {!UNBOXED(lang) && <label className={cx('inline-flex items-center gap-1 cursor-pointer', muted)} title="Off: the code can't reach the internet. Privacy mode always keeps it off.">
                  <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} /><Globe className="w-3 h-3" />Let it go online
                </label>}
                {!UNBOXED(lang) && <span className={cx('inline-flex items-center gap-1', muted)} title="Runs in its own empty folder, can't change files elsewhere or start other programs, and stops after 30 seconds."><ShieldCheck className="w-3 h-3" />Locked box</span>}
              </>}
      </div>
      {err && <p role="alert" className="mt-1.5 text-[12px] text-[var(--c-red)]">{err}</p>}
      {res && (
        <div className="mt-1.5 rounded-[8px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] text-[var(--color-text)]">
          <div className="flex items-center gap-2 px-2.5 h-7 border-b border-[var(--sep)] text-[12px]">
            <span className={cx('font-medium', res.ok ? 'text-[var(--c-green)]' : 'text-[var(--c-red)]')}>{res.summary}</span>
            {res.dir && <button type="button" className="ml-auto inline-flex items-center gap-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)]" onClick={() => void revealPath(res.dir!).catch(() => undefined)}><FolderOpen className="w-3 h-3" />Open its folder</button>}
          </div>
          {res.stdout && <pre className="px-2.5 py-2 max-h-64 overflow-auto text-[12px] font-mono whitespace-pre-wrap break-words selectable">{res.stdout}</pre>}
          {res.stderr && <pre className="px-2.5 py-2 max-h-48 overflow-auto text-[12px] font-mono whitespace-pre-wrap break-words text-[var(--c-red)] selectable">{res.stderr}</pre>}
          {!res.stdout && !res.stderr && <p className="px-2.5 py-2 text-[12px] text-[var(--color-text-muted)]">It printed nothing.</p>}
          {res.touched.length > 0 && (
            <div className="px-2.5 py-2 border-t border-[var(--sep)]">
              <p className="text-[12px] font-semibold mb-1">What it touched</p>
              <ul className="space-y-0.5 text-[12px]">
                {res.touched.map((t, i) => (
                  <li key={`${t.change}-${t.path}-${i}`} className={cx('flex gap-1.5', t.change === 'blocked' && 'text-[var(--c-orange)]')}>
                    <span className="font-medium w-[62px] shrink-0">{VERB[t.change]}</span>
                    <span className="break-all">{t.path}{t.why ? ` (tried to ${t.why})` : ''}{t.bytes !== undefined && t.change !== 'deleted' ? ` · ${t.bytes.toLocaleString()} bytes` : ''}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
