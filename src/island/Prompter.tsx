// The teleprompter view (0.25): what Lotus is saying aloud, the lyrics of the song playing, or the live
// transcript of a call, line by line like song lyrics. The line being said now is big and bright, the
// one before fades above it, the next one waits below, and the lines glide up as they go.
// Also here: the question asked when a call starts, and the one asked when it ends.
import React from 'react';
import { LayoutGrid, Music2, Phone, Pin, Square, X } from 'lucide-react';
import { Mascot } from './Mascot';
import { IconBtn, Pill } from './parts';
import { currentLine, type PromptLine } from './teleprompter';
import type { Mood } from './state';

const LH = 28;

export const PinBtn: React.FC<{ pinned: boolean; onPin: () => void }> = ({ pinned, onPin }) => (
  <IconBtn label={pinned ? 'Unpin: let the island fold away again' : 'Pin: keep the island open'} pressed={pinned} onClick={onPin}>
    <Pin className={`w-4 h-4 ${pinned ? 'text-[var(--color-accent-vibrant)] fill-current' : ''}`} />
  </IconBtn>
);

export interface PrompterProps {
  kind: 'say' | 'lyrics' | 'call';
  title: string;
  lines: PromptLine[];
  now: number;
  mood: Mood;
  hue: number;
  pinned: boolean;
  onPin: () => void;
  onMenu: () => void;
  onHide: () => void;
  /** Lyrics and calls: stop listening. */
  onStop?: () => void;
  /** A plain message (no Whisper model, Windows only…). */
  note?: string | null;
}

export const Prompter: React.FC<PrompterProps> = (p) => {
  const cur = currentLine(p.lines, p.now);
  const live = p.kind !== 'say';
  // The line being said sits in the middle row, with the next one below. When nothing comes after it
  // yet (a live call, lyrics heard as they come) it sits in the bottom row, under the two before it.
  const last = cur === p.lines.length - 1;
  const top = Math.max(0, last ? cur - 2 : cur - 1);
  const waiting = p.kind === 'call' ? 'Listening… what is said shows here.' : p.kind === 'lyrics' ? 'Listening for the words…' : '';
  return (
    <div className="px-4 pt-2.5 pb-3 flex flex-col gap-1.5" aria-label={p.title}>
      <div className="flex items-center gap-2 h-7">
        {p.kind === 'say' ? <Mascot hue={p.hue} mood={p.mood} size={22} />
          : <span className="w-[22px] h-[22px] inline-flex items-center justify-center text-[var(--color-accent-vibrant)]">{p.kind === 'call' ? <Phone className="w-4 h-4" /> : <Music2 className="w-4 h-4" />}</span>}
        <p className="flex-1 min-w-0 truncate text-[11px] font-semibold text-[var(--is-muted)]">{p.title}</p>
        {live && <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-[var(--petal-red,#ef4444)]"><span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />Live</span>}
        <PinBtn pinned={p.pinned} onPin={p.onPin} />
        <IconBtn label="Hide (it keeps going; open the island to see it again)" onClick={p.onHide}><X className="w-4 h-4" /></IconBtn>
      </div>

      {p.note ? <p className="px-1 py-2 text-[13px] leading-snug text-[var(--is-text)]">{p.note}</p> : (
        <div className="relative overflow-hidden" style={{ height: LH * 3 }} aria-live="polite">
          {!p.lines.length && <p className="absolute inset-x-1 text-[14px] text-[var(--is-muted)]" style={{ top: LH }}>{waiting}</p>}
          <div style={{ transform: `translateY(${-top * LH}px)`, transition: 'transform .45s cubic-bezier(.2,.8,.2,1)' }}>
            {p.lines.map((l, i) => {
              const now = i === cur;
              const near = i >= top && i <= top + 2;
              return (
                <p key={l.key} className="flex items-center gap-2 px-1 truncate" style={{ height: LH, opacity: !near ? 0 : now ? 1 : 0.42, transition: 'opacity .35s ease' }} aria-current={now || undefined}>
                  {(l.who === 'you' || l.who === 'them') && <span className={`shrink-0 text-[10px] font-bold uppercase ${l.who === 'you' ? 'text-[var(--color-accent-vibrant)]' : 'text-[var(--is-muted)]'}`}>{l.who === 'you' ? 'You' : 'Them'}</span>}
                  <span className={`truncate text-[var(--is-text)] ${now ? 'text-[17px] font-semibold' : 'text-[14px] font-medium'}`} style={{ transition: 'font-size .3s ease' }}>{l.text}</span>
                </p>
              );
            })}
          </div>
        </div>
      )}

      {(live || p.note) && (
        <div className="flex items-center gap-2 pt-0.5">
          <Pill onClick={p.onMenu} title="Quick buttons, now playing, next up and the note box"><LayoutGrid className="w-3.5 h-3.5" />Menu</Pill>
          <span className="flex-1" />
          {p.onStop && <Pill onClick={p.onStop} title={p.kind === 'call' ? 'Stop writing down this call' : 'Stop the lyrics'}><Square className="w-3 h-3" fill="currentColor" />Stop</Pill>}
        </div>
      )}
    </div>
  );
};

/** When a call starts: write it down? Asks every call; nothing is heard before Yes. */
export const CallOffer: React.FC<{ app: string; hue: number; onYes: () => void; onNo: () => void; note?: string | null }> = ({ app, hue, onYes, onNo, note }) => (
  <div className="px-4 pt-3 pb-3 flex flex-col gap-2" role="alertdialog" aria-label="Write down this call?">
    <div className="flex items-start gap-2.5">
      <Mascot hue={hue} mood="idle" size={28} />
      <div className="flex-1 min-w-0">
        <p className="text-[14px] font-semibold leading-snug text-[var(--is-text)]">On a call in {app}? I can write it down live, here.</p>
        <p className="mt-1 text-[12px] leading-snug text-[var(--is-muted)]">It stays on this PC and nothing is saved unless you keep it. Tell everyone on the call first: in many places, transcribing a call needs everyone's agreement.</p>
        {note && <p className="mt-1 text-[12px] leading-snug text-[var(--is-warn)]">{note}</p>}
      </div>
    </div>
    <div className="flex justify-end gap-2">
      <Pill onClick={onNo}>Not now</Pill>
      <Pill primary onClick={onYes}><Phone className="w-3.5 h-3.5" />Write it down</Pill>
    </div>
  </div>
);

/** When the call ends: keep the transcript (on the shelf) or delete it. */
export const CallDone: React.FC<{ app: string; lines: number; hue: number; onKeep: () => void; onDelete: () => void }> = ({ app, lines, hue, onKeep, onDelete }) => (
  <div className="px-4 pt-3 pb-3 flex flex-col gap-2" role="alertdialog" aria-label="Keep the transcript?">
    <div className="flex items-start gap-2.5">
      <Mascot hue={hue} mood="happy" size={28} />
      <div className="flex-1 min-w-0">
        <p className="text-[14px] font-semibold leading-snug text-[var(--is-text)]">The call {app === 'your browser' ? 'in your browser' : `in ${app}`} ended.</p>
        <p className="mt-1 text-[12px] leading-snug text-[var(--is-muted)]">Keep the transcript ({lines} {lines === 1 ? 'line' : 'lines'})? It goes on the island's shelf as a text file, and is copied.</p>
      </div>
    </div>
    <div className="flex justify-end gap-2">
      <Pill onClick={onDelete}>Delete it</Pill>
      <Pill primary onClick={onKeep}>Keep it</Pill>
    </div>
  </div>
);
