// 0.25: Ctrl+K inline editing in any Lotus text box (src/lib/inlineEdit.ts). Select text, press Ctrl+K
// (Cmd+K on a Mac), type what to change; the new text appears in a preview to Keep or Discard.
import React, { useEffect, useRef, useState } from 'react';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import { cleanInlineEdit, inlineEditMessages } from '../../lib/inlineEdit';
import { llm } from '../../services/llm';
import { liveSettings } from '../../lib/liveSettings';
import { Btn, cx } from './ui';

/** Where Ctrl+K works: text boxes you can type in (not passwords, not read-only). */
function editableTarget(el: Element | null): HTMLTextAreaElement | HTMLInputElement | null {
  if (!el) return null;
  if (el instanceof HTMLTextAreaElement && !el.readOnly && !el.disabled) return el;
  if (el instanceof HTMLInputElement && ['text', 'search', ''].includes(el.type) && !el.readOnly && !el.disabled) return el;
  return null;
}

/** Puts text into a React-controlled box so React sees the change (setRangeText + an input event). */
function replaceSelection(el: HTMLTextAreaElement | HTMLInputElement, start: number, end: number, text: string) {
  el.focus();
  el.setSelectionRange(start, end);
  el.setRangeText(text, start, end, 'select');
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

interface Target { el: HTMLTextAreaElement | HTMLInputElement; start: number; end: number; text: string; top: number; left: number; width: number }

export const InlineEditHost: React.FC = () => {
  const [t, setT] = useState<Target | null>(null);
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const close = (refocus = true) => { abort.current?.abort(); const el = t?.el; setT(null); setAsk(''); setResult(null); setError(null); setBusy(false); if (refocus) el?.focus(); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
      const el = editableTarget(document.activeElement);
      if (!el || el.selectionStart === null || el.selectionEnd === null || el.selectionStart === el.selectionEnd) return;
      e.preventDefault(); e.stopPropagation();
      const r = el.getBoundingClientRect();
      const width = Math.min(460, Math.max(320, r.width));
      const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8);
      // Above the box when it sits low on the screen (the chat box), below it otherwise.
      const top = r.top > window.innerHeight / 2 ? Math.max(8, r.top - 8) : r.bottom + 8;
      setT({ el, start: el.selectionStart, end: el.selectionEnd, text: el.value.slice(el.selectionStart, el.selectionEnd), top, left, width });
      setAsk(''); setResult(null); setError(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useEffect(() => { if (t && !result) input.current?.focus(); }, [t, result]);

  const run = async () => {
    if (!t || !ask.trim()) return;
    const model = liveSettings().selectedModel;
    if (!model) { setError('Choose a chat model first (the model menu under the chat box).'); return; }
    setBusy(true); setError(null);
    const ctrl = new AbortController(); abort.current = ctrl;
    try {
      const before = t.el.value.slice(0, t.start), after = t.el.value.slice(t.end);
      const r = await llm.chatOnce(inlineEditMessages(t.text, ask, before, after), { model, temperature: 0.3, think: false, signal: ctrl.signal, numPredict: Math.min(4096, Math.max(256, Math.ceil(t.text.length / 2) + 200)) });
      const out = cleanInlineEdit(r.content ?? '', t.text);
      if (!out.trim()) throw new Error('The model sent back nothing. Try saying it another way.');
      setResult(out);
    } catch (e) { if (!ctrl.signal.aborted) setError((e as Error).message || 'Couldn’t reach the model.'); }
    finally { setBusy(false); }
  };
  const keep = () => {
    if (!t || result === null) return;
    // The box may have changed while the model worked: only replace if the selection is still there.
    if (t.el.isConnected && t.el.value.slice(t.start, t.end) === t.text) replaceSelection(t.el, t.start, t.end, result);
    else setError('The text changed meanwhile, so nothing was replaced.');
    close();
  };

  if (!t) return null;
  const up = t.top < (t.el.getBoundingClientRect().top + 1);
  return (
    <div role="dialog" aria-label="Edit the selected text with AI" style={{ left: t.left, width: t.width, ...(up ? { bottom: window.innerHeight - t.top } : { top: t.top }) }}
      className="fixed z-[60] p-2 rounded-[12px] material-overlay shadow-lg space-y-2"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}>
      <p className="px-1 text-[12px] text-[var(--color-text-muted)] truncate"><Sparkles className="inline w-3 h-3 mr-1 -mt-0.5 text-[var(--color-accent-vibrant)]" />Change “{t.text.length > 60 ? `${t.text.slice(0, 60)}…` : t.text}”</p>
      {result === null ? (
        <div className="flex items-center gap-1.5">
          <input ref={input} value={ask} onChange={(e) => setAsk(e.target.value)} disabled={busy} aria-label="What should change?"
            placeholder="What should change? e.g. make it shorter, more polite, in Portuguese"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void run(); } }}
            className="flex-1 min-w-0 h-8 px-2.5 rounded-[8px] bg-[var(--color-bg-card)] text-[13px] shadow-[0_0_0_0.5px_var(--sep)] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]" />
          {busy ? <Btn size="sm" variant="ghost" icon={<Loader2 className="w-3.5 h-3.5 animate-spin" />} onClick={() => close()}>Stop</Btn>
            : <Btn size="sm" variant="primary" disabled={!ask.trim()} onClick={() => void run()}>Edit</Btn>}
        </div>
      ) : (<>
        <div className="max-h-48 overflow-y-auto px-2.5 py-2 rounded-[8px] bg-[var(--color-bg-card)] text-[13px] whitespace-pre-wrap selectable shadow-[0_0_0_0.5px_var(--sep)]" aria-label="New text">{result}</div>
        <div className="flex justify-end gap-1.5">
          <Btn size="sm" variant="ghost" onClick={() => setResult(null)}>Try Again</Btn>
          <Btn size="sm" variant="ghost" icon={<X className="w-3.5 h-3.5" />} onClick={() => close()}>Discard</Btn>
          <Btn size="sm" variant="primary" icon={<Check className="w-3.5 h-3.5" />} onClick={keep} autoFocus>Keep</Btn>
        </div>
      </>)}
      {error && <p role="alert" className={cx('px-1 text-[12px] text-[var(--c-red)]')}>{error}</p>}
    </div>
  );
};
