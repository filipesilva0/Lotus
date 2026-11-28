// 0.26: the clipboard history and Quick translate on the island.
//   ClipsView      what you copied, newest first, searchable; Copy again, Summarise, Translate, Fix, Keep as a snippet
//   TranslateCard  the translation of what you selected (Ctrl+Alt+L) or copied, with Copy and another language
import React, { useMemo, useState } from 'react';
import { ArrowLeft, Bookmark, Copy, Languages, Pin, PinOff, ScrollText, Search, SpellCheck, Trash2, X } from 'lucide-react';
import { IconBtn, Link, Pill, focusRing } from './parts';
import { clipAge, searchClips, type ClipEntry } from './clipHistory';

export type ClipAct = 'copy' | 'summarise' | 'translate' | 'fix' | 'snippet' | 'pin' | 'remove';

export const ClipsView: React.FC<{ clips: ClipEntry[]; now: number; onAct: (a: ClipAct, c: ClipEntry) => void; onClear: () => void; onBack: () => void; onTyping: (b: boolean) => void; status: string | null }> = ({ clips, now, onAct, onClear, onBack, onTyping, status }) => {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const shown = useMemo(() => searchClips(clips, q), [clips, q]);
  return (
    <div className="px-3 pt-2.5 pb-3 flex flex-col gap-2" role="dialog" aria-label="Clipboard history">
      <div className="flex items-center gap-2">
        <IconBtn label="Back" onClick={onBack}><ArrowLeft className="w-4 h-4" /></IconBtn>
        <div className="flex-1 min-w-0">
          <p className="text-[14px] font-semibold text-[var(--is-text)]">Clipboard</p>
          <p className="text-[11px] text-[var(--is-muted)]">{clips.length ? `${clips.length} copied · only on this PC` : 'What you copy shows up here'}</p>
        </div>
        {clips.some((c) => !c.pinned) && <Link onClick={onClear} title="Remove everything except pinned ones">Clear</Link>}
      </div>
      {clips.length > 4 && (
        <label className="h-9 rounded-full bg-[var(--is-raised)] px-3 flex items-center gap-2 focus-within:ring-1 focus-within:ring-[var(--is-hair)]">
          <Search className="w-3.5 h-3.5 text-[var(--is-muted)]" />
          <input value={q} onChange={(e) => { setQ(e.target.value); onTyping(!!e.target.value); }} placeholder="Search what you copied" aria-label="Search the clipboard history"
            className="flex-1 min-w-0 bg-transparent outline-none text-[13px] text-[var(--is-text)] placeholder:text-[var(--is-muted)]" />
        </label>
      )}
      {status && <p role="status" className="px-1 text-[12px] text-[var(--is-text)]">{status}</p>}
      <ul className="max-h-[300px] overflow-y-auto space-y-1" aria-label="Copied text">
        {shown.map((c) => {
          const isOpen = open === c.id;
          return (
            <li key={c.id} className={`rounded-[14px] ${isOpen ? 'bg-[var(--is-card)]' : ''}`}>
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : c.id)}
                className={`w-full min-h-10 px-2.5 py-1.5 rounded-[14px] flex items-start gap-2 text-left hover:bg-[var(--is-raised)] ${focusRing}`}>
                {c.pinned && <Pin className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--color-accent-vibrant)]" aria-label="Pinned" />}
                <span className={`flex-1 min-w-0 text-[12px] leading-snug text-[var(--is-text)] ${isOpen ? 'line-clamp-4' : 'line-clamp-2'}`}>{c.text.trim().replace(/\s+/g, ' ')}</span>
                <span className="shrink-0 text-[11px] tabular-nums text-[var(--is-muted)]">{clipAge(c.at, now)}</span>
              </button>
              {isOpen && (
                <div className="px-2 pb-2 pt-0.5 flex flex-wrap items-center gap-1.5">
                  <Pill primary onClick={() => onAct('copy', c)}><Copy className="w-3.5 h-3.5" />Copy</Pill>
                  <Pill onClick={() => onAct('summarise', c)}><ScrollText className="w-3.5 h-3.5" />Summarise</Pill>
                  <Pill onClick={() => onAct('translate', c)}><Languages className="w-3.5 h-3.5" />Translate</Pill>
                  <Pill onClick={() => onAct('fix', c)}><SpellCheck className="w-3.5 h-3.5" />Fix</Pill>
                  <span className="flex-1" />
                  <IconBtn label="Keep as a snippet" onClick={() => onAct('snippet', c)}><Bookmark className="w-4 h-4" /></IconBtn>
                  <IconBtn label={c.pinned ? 'Unpin' : 'Pin: kept when you clear'} onClick={() => onAct('pin', c)}>{c.pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}</IconBtn>
                  <IconBtn label="Remove" onClick={() => onAct('remove', c)}><Trash2 className="w-4 h-4" /></IconBtn>
                </div>
              )}
            </li>
          );
        })}
        {!shown.length && clips.length > 0 && <li className="px-2 py-3 text-[12px] text-[var(--is-muted)]">Nothing copied matches “{q}”.</li>}
      </ul>
    </div>
  );
};

export interface TranslateState { text: string; to: string; result: string | null; busy: boolean; error: string | null }

/** Languages offered beside the one in Settings. */
export const LANGS = ['English', 'Portuguese', 'Spanish', 'French', 'German', 'Italian', 'Dutch', 'Polish', 'Ukrainian', 'Turkish', 'Arabic', 'Hindi', 'Chinese', 'Japanese', 'Korean'];

export const TranslateCard: React.FC<{ t: TranslateState; onLang: (l: string) => void; onCopy: () => void; onClose: () => void; copied: boolean }> = ({ t, onLang, onCopy, onClose, copied }) => (
  <div className="px-3 pt-2.5 pb-3 flex flex-col gap-2" role="dialog" aria-label={`Translation into ${t.to}`}>
    <div className="flex items-start gap-2 pl-1">
      <Languages className="w-4 h-4 mt-0.5 shrink-0 text-[var(--color-accent-vibrant)]" />
      <div className="flex-1 min-w-0">
        <p className="text-[11px] text-[var(--is-muted)]">Translating</p>
        <p className="text-[12px] leading-snug text-[var(--is-muted)] line-clamp-2">“{t.text.trim().replace(/\s+/g, ' ')}”</p>
      </div>
      <IconBtn label="Close" onClick={onClose}><X className="w-4 h-4" /></IconBtn>
    </div>
    <div className="rounded-[16px] bg-[var(--is-card)] px-3 py-2.5 min-h-[52px]" aria-live="polite">
      {t.error ? <p className="text-[12px] text-[var(--is-warn)]">{t.error}</p>
        : t.result ? <p className="text-[14px] leading-snug text-[var(--is-text)] whitespace-pre-wrap max-h-[220px] overflow-y-auto select-text">{t.result}</p>
          : <p className="text-[13px] text-[var(--is-muted)] animate-pulse">Translating into {t.to}…</p>}
    </div>
    <div className="flex items-center gap-1.5">
      <label className="sr-only" htmlFor="island-lang">Translate into</label>
      <select id="island-lang" value={t.to} onChange={(e) => onLang(e.target.value)} disabled={t.busy}
        className={`h-8 px-3 rounded-full bg-[var(--is-raised)] text-[12px] font-semibold text-[var(--is-text)] outline-none disabled:opacity-50 ${focusRing}`}>
        {[t.to, ...LANGS.filter((l) => l !== t.to)].map((l) => <option key={l} value={l}>{l}</option>)}
      </select>
      <span className="flex-1" />
      <Pill primary disabled={!t.result} onClick={onCopy}><Copy className="w-3.5 h-3.5" />{copied ? 'Copied' : 'Copy'}</Pill>
    </div>
  </div>
);
