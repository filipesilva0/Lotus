// 0.21: the working parts of a prompt box that Chat and Work share, so the two boxes look and behave
// the same: the model menu, dictation, the attachment chips and a text field that grows as you type.
// (PromptBox.tsx holds the shell and slots; this file holds the pieces with state.)

import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, Boxes, Brain, Check, ChevronDown, FileText, Mic, MicOff, Square, X } from 'lucide-react';
import { IconBtn, cx } from './ui';
import { PickerButton } from './PromptBox';
import { prettyModelName } from '../../models/names';
import { sharedChatModel, useShare } from '../../lib/share';
import { MicRecorder, micErrorMessage } from '../../lib/audio';
import { transcribe } from '../../voice/voice';
import { THINK_LEVELS, thinkLabel, type ThinkLevel } from '../../chat/thinkLevel';

export interface MenuModel { id: string; name: string; tag: string }

/** The model picker at the right of the box row, with its menu opening upwards. */
export const ModelMenu: React.FC<{ model: string; models: MenuModel[]; onModel: (id: string) => void; onOpenModels: () => void; heading?: string; title?: string; onPicked?: () => void }> = ({ model, models, onModel, onOpenModels, heading = 'Chat model', title, onPicked }) => {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // 0.42: while chat is shared with the network only the shared model runs; the others wait until sharing is off.
  const shared = sharedChatModel(useShare());
  const locked = shared && models.some((m) => m.id === shared) ? shared : null;
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <PickerButton open={open} onClick={() => setOpen((o) => !o)} title={title ?? (model ? `Model (${model})` : 'Model')}
        text={model ? prettyModelName(model) : 'Choose a model'}
        chevron={<ChevronDown className={cx('w-3.5 h-3.5 shrink-0 opacity-70 transition-transform', open && 'rotate-180')} />} />
      {open && (
        <div role="listbox" aria-label="Models" className="material-frosted absolute bottom-full right-0 mb-2 w-[300px] max-h-[320px] overflow-y-auto p-1 rounded-[10px] z-30">
          <p className="px-2.5 pt-1.5 pb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">{heading}</p>
          {!models.length && <p className="px-2.5 py-2 text-[12px] text-[var(--color-text-muted)]">No models listed. Start Ollama, or download a model.</p>}
          {locked && <p className="px-2.5 pb-1.5 text-[12px] leading-snug text-[var(--color-text-muted)]">Lotus is sharing {prettyModelName(locked) || locked} with your network, so it is the only model that runs. The others come back when sharing is off (Settings → Models).</p>}
          {models.map((m) => {
            const off = !!locked && m.id !== locked;
            return (
            <button key={m.id} type="button" role="option" aria-selected={m.id === model} aria-disabled={off || undefined} disabled={off} onClick={() => { onModel(m.id); setOpen(false); onPicked?.(); }}
              className={cx('w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[6px] text-left text-[13px] focus:outline-none focus-visible:bg-[var(--hover)]', off ? 'opacity-50 cursor-not-allowed' : m.id === model ? 'bg-[var(--color-accent-pastel)]' : 'hover:bg-[var(--hover)]')}>
              <span className="w-4 shrink-0">{m.id === model && <Check className="w-3.5 h-3.5 text-[var(--color-accent-vibrant)]" />}</span>
              <span className="flex-1 min-w-0 truncate">{m.name}</span>
              <span className="text-[12px] text-[var(--color-text-muted)] shrink-0">{m.tag}</span>
            </button>
            );
          })}
          <div role="separator" className="my-1 mx-2 h-px bg-[var(--sep)]" />
          <button type="button" onClick={() => { setOpen(false); onOpenModels(); }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[6px] text-left text-[13px] hover:bg-[var(--hover)] focus:outline-none focus-visible:bg-[var(--hover)]">
            <Boxes className="w-3.5 h-3.5 ml-0.5 mr-0.5 text-[var(--color-text-muted)]" />Get more models…
          </button>
        </div>
      )}
    </div>
  );
};

/** Dictation: records, transcribes with local Whisper and hands the words back. */
/**
 * 0.24.2: the mic is the one voice control in the box. Click it to dictate. Where the page also has
 * hands-free talk (Work), a small arrow next to it offers "Talk hands-free"; while talking, the mic shows
 * Listening or Speaking and a click ends the talk. (0.24.0 had a separate Talk button next to the mic,
 * which looked like the same thing twice.)
 */
/** Pages without their own talk loop (Chat, Images, Voice) offer a voice call with Lotus instead. App listens. */
export const START_CALL_EVENT = 'lotus:start-call';
export const callTalk: TalkControl = { on: false, onToggle: () => window.dispatchEvent(new CustomEvent(START_CALL_EVENT)), tip: 'Opens a voice call with Lotus: it listens, answers out loud and listens again.' };
export interface TalkControl { on: boolean; state?: 'listening' | 'speaking' | 'idle'; onToggle: () => void; tip?: string }
export const DictateButton: React.FC<{ onText: (said: string) => void; onNotice: (n: string | null) => void; disabled?: boolean; talk?: TalkControl }> = ({ onText, onNotice, disabled, talk }) => {
  const [rec, setRec] = useState(false);
  const [busy, setBusy] = useState(false);
  const recorder = useRef<MicRecorder | null>(null);
  useEffect(() => () => recorder.current?.cancel(), []);
  const toggle = async () => {
    onNotice(null);
    if (busy) return;
    if (!rec) {
      try { recorder.current = new MicRecorder(); await recorder.current.start(); setRec(true); } catch (e) { onNotice(micErrorMessage(e)); }
      return;
    }
    setRec(false); setBusy(true);
    try {
      const r = await recorder.current!.stop();
      const said = await transcribe(r.wav);
      if (said) onText(said); else onNotice('Heard nothing. Try again a little closer to the mic.');
    } catch (e) { onNotice((e as Error).message); } finally { setBusy(false); }
  };
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [menu]);
  if (talk?.on) {
    const label = talk.state === 'listening' ? 'Listening' : talk.state === 'speaking' ? 'Speaking' : 'Talking';
    return (
      <button type="button" onClick={talk.onToggle} aria-pressed="true" aria-label={`${label}. End hands-free talk`} data-tip="End hands-free talk"
        className="tip h-8 inline-flex items-center gap-1.5 px-2.5 rounded-full text-[13px] font-medium is-selected focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]">
        <AudioLines className={cx('w-4 h-4', talk.state === 'listening' && 'animate-pulse')} />{label}<Square className="w-2.5 h-2.5 ml-0.5" fill="currentColor" aria-hidden="true" />
      </button>
    );
  }
  const mic = (
    <button type="button" onClick={() => void toggle()} disabled={disabled} aria-pressed={rec} aria-label={rec ? 'Stop dictation' : busy ? 'Transcribing…' : 'Dictate'} data-tip={rec ? 'Stop dictation' : busy ? 'Transcribing…' : 'Dictate (local Whisper)'}
      className={cx('tip w-8 h-8 inline-flex items-center justify-center rounded-full hover:bg-[var(--hover)] disabled:opacity-40 focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]', rec ? 'text-[var(--c-red)] animate-pulse' : 'text-[var(--color-text-main)]')}>
      {rec ? <MicOff className="w-[18px] h-[18px]" /> : <Mic className="w-[18px] h-[18px]" />}
    </button>
  );
  if (!talk) return mic;
  return (
    <div ref={box} className="relative inline-flex items-center">
      {mic}
      <button type="button" aria-haspopup="menu" aria-expanded={menu} aria-label="More voice options" data-tip={menu ? undefined : 'More voice options'} disabled={disabled || rec || busy}
        onClick={() => setMenu((m) => !m)}
        className="tip w-4 h-8 -ml-1 inline-flex items-center justify-center rounded-full text-[var(--color-text-muted)] hover:text-[var(--color-text-main)] disabled:opacity-40 focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]">
        <ChevronDown className={cx('w-3 h-3 transition-transform', menu && 'rotate-180')} />
      </button>
      {menu && (
        <div role="menu" aria-label="Voice" className="material-frosted absolute bottom-full right-0 mb-2 w-[260px] p-1 rounded-[10px] z-30">
          <button type="button" role="menuitem" onClick={() => { setMenu(false); void toggle(); }}
            className="w-full flex items-start gap-2 px-2.5 py-1.5 rounded-[6px] text-left hover:bg-[var(--hover)] focus:outline-none focus-visible:bg-[var(--hover)]">
            <Mic className="w-4 h-4 mt-0.5 shrink-0" /><span><span className="block text-[13px] font-medium">Dictate</span><span className="block text-[12px] leading-snug text-[var(--color-text-muted)]">Say it, and the words go in the box.</span></span>
          </button>
          <button type="button" role="menuitem" onClick={() => { setMenu(false); talk.onToggle(); }}
            className="w-full flex items-start gap-2 px-2.5 py-1.5 rounded-[6px] text-left hover:bg-[var(--hover)] focus:outline-none focus-visible:bg-[var(--hover)]">
            <AudioLines className="w-4 h-4 mt-0.5 shrink-0" /><span><span className="block text-[13px] font-medium">Talk hands-free</span><span className="block text-[12px] leading-snug text-[var(--color-text-muted)]">{talk.tip ?? 'It listens, works, answers out loud and listens again.'}</span></span>
          </button>
        </div>
      )}
    </div>
  );
};

/** Files waiting to be sent, as chips (pictures show a thumbnail), and the drop hint while dragging. */
export const AttachmentChips: React.FC<{ files: File[]; previews: Record<string, string>; drag: boolean; onRemove: (i: number) => void }> = ({ files, previews, drag, onRemove }) => (files.length > 0 || drag) ? (
  <div className="flex flex-wrap gap-2 px-3.5 pt-3" aria-label="Attachments">
    {drag && !files.length && <p className="text-[12px] text-[var(--color-text-muted)] px-1 py-2">Drop images, PDFs, Office documents, text or code files to attach them. You can also paste them.</p>}
    {files.map((f, i) => {
      const url = previews[f.name + f.size];
      return (
        <span key={f.name + i} className="inline-flex items-center gap-1.5 h-8 pl-1.5 pr-1 rounded-[8px] bg-[var(--hover)] text-[12px] max-w-[220px]">
          {url ? <img src={url} alt="" className="w-6 h-6 rounded-[4px] object-cover" /> : <FileText className="w-3.5 h-3.5 ml-1" />}
          <span className="truncate">{f.name}</span>
          <IconBtn label={`Remove ${f.name}`} className="!w-5 !h-5" onClick={() => onRemove(i)}><X className="w-3 h-3" /></IconBtn>
        </span>
      );
    })}
  </div>
) : null;

/** Files plus picture thumbnails, for a prompt box's attach button, paste and drop. */
export function useAttachments() {
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const add = (list: FileList | File[]) => {
    const arr = Array.from(list);
    setFiles((f) => [...f, ...arr]);
    arr.filter((f) => f.type.startsWith('image/')).forEach((f) => setPreviews((p) => ({ ...p, [f.name + f.size]: URL.createObjectURL(f) })));
  };
  const remove = (i: number) => setFiles((l) => l.filter((_, j) => j !== i));
  const clear = () => { setFiles([]); setPreviews({}); };
  return { files, previews, add, remove, clear };
}

/** The text field starts one line high and grows with the text up to 200 px. */
export function useAutoGrow(ref: React.RefObject<HTMLTextAreaElement | null>, text: string) {
  useEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; } }, [ref, text]);
}

/**
 * 0.24: Thinking level (Off, Low, Medium, High, Max) in place of the on/off Think button, in Chat and
 * Work. The pill reads "Think" when off and "Think · High" when on; its menu opens upwards with a short
 * line on what each level does. Arrow keys move through the levels, Enter or a click picks one.
 */
export const ThinkMenu: React.FC<{ value: ThinkLevel; onChange: (l: ThinkLevel) => void; disabled?: boolean }> = ({ value, onChange, disabled }) => {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    // Focus the chosen level so arrow keys start from it.
    requestAnimationFrame(() => items.current[THINK_LEVELS.findIndex((l) => l.id === value)]?.focus());
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = value !== 'off';
  const tip = on ? `Thinking: ${thinkLabel(value)}. ${THINK_LEVELS.find((l) => l.id === value)!.hint}` : 'Thinking is off. Choose how much the model thinks before it answers.';
  const move = (e: React.KeyboardEvent, i: number) => {
    const n = THINK_LEVELS.length;
    const to = e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowUp' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to >= 0) { e.preventDefault(); items.current[to]?.focus(); }
  };
  return (
    <div ref={box} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={disabled}
        data-tip={open ? undefined : tip} data-tip-wrap="" aria-label={on ? `Thinking level: ${thinkLabel(value)}` : 'Thinking level: Off'}
        className={cx('tip h-8 inline-flex items-center gap-1.5 pl-2.5 pr-2 rounded-full text-[13px] transition-colors duration-100 disabled:opacity-40 focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]',
          on ? 'is-selected font-medium' : open ? 'bg-[var(--pressed)] text-[var(--color-text-main)]' : 'text-[var(--color-text-muted)] hover:bg-[var(--hover)] hover:text-[var(--color-text-main)]')}>
        <Brain className="w-4 h-4" />
        <span>Think{on && <span className="opacity-80"> · {thinkLabel(value)}</span>}</span>
        <ChevronDown className={cx('w-3.5 h-3.5 opacity-70 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div role="menu" aria-label="Thinking level" className="material-frosted absolute bottom-full left-0 mb-2 w-[300px] p-1 rounded-[10px] z-30">
          <p className="px-2.5 pt-1.5 pb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">Thinking level</p>
          {THINK_LEVELS.map((l, i) => (
            <button key={l.id} ref={(el) => { items.current[i] = el; }} type="button" role="menuitemradio" aria-checked={l.id === value}
              onClick={() => { onChange(l.id); setOpen(false); }} onKeyDown={(e) => move(e, i)}
              className={cx('w-full flex items-start gap-2 px-2.5 py-1.5 rounded-[6px] text-left focus:outline-none focus-visible:bg-[var(--hover)]', l.id === value ? 'bg-[var(--color-accent-pastel)]' : 'hover:bg-[var(--hover)]')}>
              <span className="w-4 shrink-0 pt-0.5">{l.id === value && <Check className="w-3.5 h-3.5 text-[var(--color-accent-vibrant)]" />}</span>
              <span className="flex-1 min-w-0">
                <span className="flex items-center gap-2 text-[13px] font-medium">{l.label}<LevelBars n={i} /></span>
                <span className="block text-[12px] leading-snug text-[var(--color-text-muted)]">{l.hint}</span>
              </span>
            </button>
          ))}
          <p className="px-2.5 pt-1.5 pb-1 text-[11px] leading-snug text-[var(--color-text-muted)]">Higher levels take longer on any computer, but don’t need more memory.</p>
        </div>
      )}
    </div>
  );
};

/** Four small bars: how many are filled shows the level at a glance (Off = none, Max = all). */
const LevelBars: React.FC<{ n: number }> = ({ n }) => (
  <span className="inline-flex items-end gap-[2px] h-3" aria-hidden="true">
    {[0, 1, 2, 3].map((k) => <span key={k} className={cx('w-[3px] rounded-full', k < n ? 'bg-[var(--color-accent-vibrant)]' : 'bg-[var(--sep)]')} style={{ height: 4 + k * 2.5 }} />)}
  </span>
);
