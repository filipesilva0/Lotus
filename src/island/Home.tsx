// The island's home (0.23): what opens when you push the mouse to the top of the screen, or hover the
// pill. Top to bottom, only what has something to show:
//   header      Petal, what's happening (or "All quiet"), Open Lotus, Hide
//   activity    everything still running, each with its ring
//   widgets     now playing · focus timer · next up · the shelf
//   quick row   the buttons you pinned (Edit to change them)
//   note box    ask Lotus, or keep a note in memory or on the task board
import { brief } from './motion';
import React, { useState } from 'react';
import {
  ArrowUp, Brain, MicVocal, CalendarClock, CircleCheck, Clapperboard, Image as ImageIcon, ListPlus, MessageSquare, Mic, Music2,
  Pause, Phone, Play, Repeat, ScrollText, SkipBack, SkipForward, Sparkles, SquareKanban, Workflow, Timer, Briefcase, Volume2, X, Inbox,
  ScanSearch, Languages, ClipboardList, NotebookPen, Plus, Link2, Bookmark,
} from 'lucide-react';
import type { Snippet } from './snippets';
import { isLink } from './snippets';
import { thoughtLabel, thoughtTarget, type ThoughtTo } from './thoughts';
import { songProgress } from './nowPlaying';
import { Mascot } from './Mascot';
import { LotusMark } from '../components/common/LotusMark';
import { AgentFace } from '../components/common/AgentFace';
import { Card, IconBtn, Label, Link, Pill, Ring, Tile, focusRing } from './parts';
import { ACTIONS, MAX_PINS, actionById } from './actions';
import type { Activity, Mood } from './state';
import type { NowPlaying, ShelfItem } from './sources';
import type { NextRow } from './nextUp';
import { Focus, focusLabel, focusLeft } from './focus';
import { PinBtn } from './Prompter';

export const ACTION_ICON: Record<string, React.FC<{ className?: string }>> = {
  ask: MessageSquare, dictate: Mic, call: Phone, image: ImageIcon, 'clip-summary': ScrollText, 'read-clip': Volume2, focus: Timer,
  work: Briefcase, video: Clapperboard, tasks: Workflow, screen: ScanSearch, translate: Languages, clips: ClipboardList,
};

export interface PinOption { id: string; label: string; hint: string }

export interface HomeProps {
  mood: Mood;
  hue: number;
  kicker: string;
  title: string;
  head?: Activity;
  running: Activity[];
  media: NowPlaying | null;
  onMedia: (a: 'toggle' | 'next' | 'prev') => void;
  focus: Focus | null;
  now: number;
  onFocus: (a: 'pause' | 'resume' | 'stop') => void;
  next: NextRow[];
  onJoin: (url: string) => void;
  onFocusTask: (id: string, title: string) => void;
  shelf: ShelfItem[];
  onOpenShelf: () => void;
  pins: PinOption[];
  allPins: PinOption[];
  onPins: (ids: string[]) => void;
  onAction: (id: string) => void;
  onAsk: (text: string) => void;
  onRemember: (text: string) => Promise<string>;
  onAddTask: (text: string) => Promise<string>;
  onDictate: () => void;
  onOpen: () => void;
  onHide: () => void;
  onTyping: (busy: boolean) => void;
  /** 0.23.1: while Lotus works, the header goes back to the "what Lotus is doing" view. */
  onShowWork?: () => void;
  /** A short note from the island (a routine started, nothing copied). */
  notice?: string | null;
  /** 0.25: the pin keeps the island open. */
  pinned: boolean;
  onPin: () => void;
  /** 0.25: show the lyrics of what's playing (when Lyrics isn't off in Settings). */
  onLyrics?: () => void;
  lyricsOn?: boolean;
  /** 0.26: saved snippets and links: a click copies (or opens) one; + keeps what's on the clipboard. */
  snippets: Snippet[];
  onSnippet: (s: Snippet) => void;
  onAddSnippet: () => void;
  onRemoveSnippet: (id: string) => void;
  /** 0.26: where a thought goes by default (Ctrl+Enter), and the notes file. */
  thoughtTo: ThoughtTo;
  onKeepNote: (text: string) => Promise<string>;
  /** 0.26: the clipboard history (when it's on). */
  clipCount: number | null;
  onOpenClips: () => void;
}

const pinIcon = (id: string) => ACTION_ICON[id] ?? (id.startsWith('routine:') ? Repeat : Sparkles);

export const Home: React.FC<HomeProps> = (p) => {
  const [text, setText] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const left = p.focus ? focusLeft(p.focus, p.now) : 0;
  const say = (m: string) => { setSaved(m); setTimeout(() => setSaved(null), 2600); };
  const keep = async (fn: (t: string) => Promise<string>, t = text.trim()) => { if (!t) return; say(await fn(t)); setText(''); p.onTyping(false); };
  const keepers: Record<ThoughtTo, (t: string) => Promise<string>> = { memory: p.onRemember, task: p.onAddTask, notes: p.onKeepNote };
  /** 0.26: Ctrl+Enter keeps the thought where Settings says ("task:" or "note:" in front sends it there instead). */
  const keepDefault = () => { const d = thoughtTarget(text, p.thoughtTo); if (d.text) void keep(keepers[d.to], d.text); };
  const [editSnips, setEditSnips] = useState(false);

  if (editing) return <PinEditor all={p.allPins} chosen={p.pins.map((x) => x.id)} onDone={(ids) => { p.onPins(ids); setEditing(false); }} />;

  return (
    <div className="p-3 flex flex-col gap-2">
      {/* Header */}
      <div className="flex items-center gap-2.5 pl-1">
        {p.head?.agent ? <AgentFace name={p.head.agent} size={32} animate={!p.head.done} mood={p.head.done ? undefined : 'thinking'} /> : <Mascot hue={p.hue} mood={p.mood} size={32} />}
        {p.onShowWork ? (
          <button type="button" onClick={p.onShowWork} title="Back to what Lotus is doing" className={`flex-1 min-w-0 text-left rounded-[10px] -my-1 py-1 px-1 -mx-1 hover:bg-[var(--is-raised)] ${focusRing}`}>
            <p className="text-[11px] leading-tight text-[var(--is-muted)]">{p.kicker} ›</p>
            <p className="truncate text-[15px] font-semibold leading-snug text-[var(--is-text)]">{brief(p.title, 34)}</p>
          </button>
        ) : (
          <div className="flex-1 min-w-0">
            <p className="text-[11px] leading-tight text-[var(--is-muted)]">{p.kicker}</p>
            <p className="truncate text-[15px] font-semibold leading-snug text-[var(--is-text)]">{brief(p.title, 34)}</p>
          </div>
        )}
        {p.head && <span className="flex items-center gap-1.5 text-[12px] font-semibold tabular-nums text-[var(--color-accent-vibrant)]">
          {p.head.progress != null && !p.head.done && `${Math.round(p.head.progress * 100)}%`}<Ring progress={p.head.progress ?? null} done={p.head.done} size={20} /></span>}
        <IconBtn label="Open Lotus" onClick={p.onOpen}><LotusMark size={18} /></IconBtn>
        <PinBtn pinned={p.pinned} onPin={p.onPin} />
        <IconBtn label="Hide until something new happens" onClick={p.onHide}><X className="w-4 h-4" /></IconBtn>
      </div>

      {p.running.length > 1 && (
        <ul className="-mt-1 pl-[50px] pr-1 space-y-0.5" aria-label="Also running">
          {p.running.slice(1, 5).map((a) => (
            <li key={a.id} className="h-6 flex items-center gap-2 text-[12px] text-[var(--is-muted)]">
              {a.agent && <AgentFace name={a.agent} size={16} mood="thinking" />}
              <span className="flex-1 truncate">{a.label}</span><Ring progress={a.progress ?? null} />
            </li>
          ))}
        </ul>
      )}

      {/* Widgets */}
      {p.media && (
        <Card label="Now playing">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 shrink-0 rounded-[10px] bg-[var(--is-raised)] inline-flex items-center justify-center text-[var(--color-accent-vibrant)]"><Music2 className="w-4 h-4" /></span>
            <div className="flex-1 min-w-0">
              <p className="truncate text-[13px] font-semibold text-[var(--is-text)]">{p.media.title}</p>
              <p className="truncate text-[11px] text-[var(--is-muted)]">{[p.media.artist, p.media.app].filter(Boolean).join(' · ')}</p>
            </div>
            {p.onLyrics && <IconBtn label={p.lyricsOn ? 'Hide the lyrics' : 'Show the lyrics'} pressed={!!p.lyricsOn} onClick={p.onLyrics}><MicVocal className={`w-4 h-4 ${p.lyricsOn ? 'text-[var(--color-accent-vibrant)]' : ''}`} /></IconBtn>}
            <IconBtn label="Previous" onClick={() => p.onMedia('prev')}><SkipBack className="w-4 h-4" /></IconBtn>
            <IconBtn label={p.media.playing ? 'Pause' : 'Play'} tone="raised" big onClick={() => p.onMedia('toggle')}>{p.media.playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}</IconBtn>
            <IconBtn label="Next" onClick={() => p.onMedia('next')}><SkipForward className="w-4 h-4" /></IconBtn>
          </div>
          {(() => {
            // 0.26: where the song is, when the player says (Spotify and most browsers do).
            const sp = songProgress(p.media.positionMs, p.media.lengthMs);
            return sp ? (
              <div className="mt-2 flex items-center gap-2 text-[10px] tabular-nums text-[var(--is-muted)]">
                <span>{sp.at}</span>
                <div className="flex-1 h-1 rounded-full bg-[var(--is-track)] overflow-hidden" role="progressbar" aria-label="Song position" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(sp.part * 100)}>
                  <div className="h-full rounded-full bg-[var(--is-muted)]" style={{ width: `${sp.part * 100}%` }} />
                </div>
                <span>{sp.length}</span>
              </div>
            ) : null;
          })()}
        </Card>
      )}

      {p.focus && (
        <Card label="Focus timer">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 shrink-0 inline-flex items-center justify-center"><Ring progress={1 - left / p.focus.total} size={30} /></span>
            <div className="flex-1 min-w-0">
              <p className="text-[18px] font-semibold tabular-nums leading-none text-[var(--is-text)]">{focusLabel(left)}</p>
              <p className="truncate text-[11px] mt-1 text-[var(--is-muted)]">{p.focus.task ? `Focusing on ${p.focus.task.title}` : 'Focus time'}{p.focus.since === null ? ' · paused' : ''}</p>
            </div>
            {p.focus.since === null
              ? <IconBtn label="Resume" tone="raised" big onClick={() => p.onFocus('resume')}><Play className="w-4 h-4" /></IconBtn>
              : <IconBtn label="Pause" tone="raised" big onClick={() => p.onFocus('pause')}><Pause className="w-4 h-4" /></IconBtn>}
            <IconBtn label="Stop the timer" onClick={() => p.onFocus('stop')}><X className="w-4 h-4" /></IconBtn>
          </div>
        </Card>
      )}

      {p.next.length > 0 && (
        <Card label="Next up">
          <Label>Next up</Label>
          <ul className="mt-1 space-y-1">
            {p.next.map((r) => {
              const Icon = r.kind === 'meeting' ? CalendarClock : r.kind === 'task' ? CircleCheck : Repeat;
              return (
                <li key={r.id} className="min-h-7 flex items-center gap-2 px-1">
                  <Icon className="w-4 h-4 shrink-0 text-[var(--is-muted)]" />
                  <span className="flex-1 min-w-0 truncate text-[12px] text-[var(--is-text)]">{r.title}</span>
                  <span className={`shrink-0 text-[11px] tabular-nums ${r.meta === 'overdue' ? 'text-[var(--is-warn)]' : 'text-[var(--is-muted)]'}`}>{r.meta}</span>
                  {r.kind === 'meeting' && r.join && <Pill primary onClick={() => p.onJoin(r.join!)}>Join</Pill>}
                  {r.kind === 'task' && !p.focus && <IconBtn label={`Focus on ${r.title}`} onClick={() => p.onFocusTask(r.id, r.title)}><Timer className="w-3.5 h-3.5" /></IconBtn>}
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {p.shelf.length > 0 && (
        <button type="button" onClick={p.onOpenShelf} className={`rounded-[20px] bg-[var(--is-card)] hover:bg-[var(--is-raised)] px-3 py-2 flex items-center gap-2 text-left ${focusRing}`}>
          <Inbox className="w-4 h-4 shrink-0 text-[var(--is-muted)]" />
          <span className="text-[12px] font-semibold text-[var(--is-text)]">Shelf</span>
          <span className="flex-1 min-w-0 truncate text-[12px] text-[var(--is-muted)]">{p.shelf.slice(0, 3).map((s) => s.name).join(', ')}{p.shelf.length > 3 ? ` and ${p.shelf.length - 3} more` : ''}</span>
          <span className="shrink-0 min-w-5 h-5 px-1.5 rounded-full bg-[var(--is-raised)] text-[11px] font-semibold tabular-nums inline-flex items-center justify-center text-[var(--is-text)]">{p.shelf.length}</span>
        </button>
      )}

      {p.clipCount !== null && (
        <button type="button" onClick={p.onOpenClips} className={`rounded-[20px] bg-[var(--is-card)] hover:bg-[var(--is-raised)] px-3 py-2 flex items-center gap-2 text-left ${focusRing}`}>
          <ClipboardList className="w-4 h-4 shrink-0 text-[var(--is-muted)]" />
          <span className="text-[12px] font-semibold text-[var(--is-text)]">Clipboard</span>
          <span className="flex-1 min-w-0 truncate text-[12px] text-[var(--is-muted)]">{p.clipCount ? 'What you copied lately' : 'Nothing copied yet'}</span>
          <span className="shrink-0 min-w-5 h-5 px-1.5 rounded-full bg-[var(--is-raised)] text-[11px] font-semibold tabular-nums inline-flex items-center justify-center text-[var(--is-text)]">{p.clipCount}</span>
        </button>
      )}

      {/* 0.26: saved snippets and links */}
      {(p.snippets.length > 0 || editSnips) && (
        <div>
          <Label action={<Link onClick={() => setEditSnips((v) => !v)} title="Add or remove snippets">{editSnips ? 'Done' : 'Edit'}</Link>}>Snippets</Label>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {p.snippets.map((s) => {
              const link = isLink(s.text);
              return editSnips
                ? <span key={s.id} className="h-8 pl-3 pr-1 rounded-full bg-[var(--is-raised)] inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--is-text)]">{s.label}<IconBtn label={`Remove ${s.label}`} onClick={() => p.onRemoveSnippet(s.id)}><X className="w-3.5 h-3.5" /></IconBtn></span>
                : <Pill key={s.id} title={link ? `Open ${s.text}` : `Copy: ${s.text.slice(0, 120)}`} onClick={() => p.onSnippet(s)}>{link ? <Link2 className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}{s.label}</Pill>;
            })}
            {editSnips && <Pill onClick={p.onAddSnippet} title="Keep what's on the clipboard as a snippet (text or a link)"><Plus className="w-3.5 h-3.5" />From clipboard</Pill>}
          </div>
        </div>
      )}

      {/* Quick buttons */}
      <div>
        <Label action={<span className="flex items-center gap-3">{!p.snippets.length && !editSnips && <Link onClick={() => setEditSnips(true)} title="Save text and links you paste often">Snippets</Link>}<Link onClick={() => setEditing(true)} title="Choose the buttons">Edit</Link></span>}>Quick buttons</Label>
        <div className="mt-1 flex gap-1">
          {p.pins.map((x) => { const I = pinIcon(x.id); return <Tile key={x.id} label={x.label} hint={x.hint} active={x.id === 'focus' && !!p.focus} onClick={() => p.onAction(x.id)}><I className="w-[18px] h-[18px]" /></Tile>; })}
        </div>
      </div>

      {/* Ask, or keep a note */}
      <form onSubmit={(e) => { e.preventDefault(); const t = text.trim(); if (t) { p.onAsk(t); setText(''); p.onTyping(false); } }}
        className="flex items-center gap-1 rounded-full bg-[var(--is-raised)] pl-3.5 pr-1 h-10 ring-1 ring-transparent focus-within:ring-[var(--is-hair)]">
        <input value={text} aria-label="Ask Lotus, or write a note" placeholder="Ask Lotus, or write a note…"
          onChange={(e) => { setText(e.target.value); p.onTyping(!!e.target.value); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') { setText(''); p.onTyping(false); }
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); keepDefault(); }
          }}
          className="flex-1 min-w-0 bg-transparent outline-none text-[13px] text-[var(--is-text)] placeholder:text-[var(--is-muted)]" />
        {text.trim() ? <>
          <IconBtn label="Keep in memory" pressed={p.thoughtTo === 'memory'} onClick={() => void keep(p.onRemember)}><Brain className="w-4 h-4" /></IconBtn>
          <IconBtn label="Add to my tasks" pressed={p.thoughtTo === 'task'} onClick={() => void keep(p.onAddTask)}><ListPlus className="w-4 h-4" /></IconBtn>
          <IconBtn label="Add to my notes file" pressed={p.thoughtTo === 'notes'} onClick={() => void keep(p.onKeepNote)}><NotebookPen className="w-4 h-4" /></IconBtn>
          <button type="submit" aria-label="Ask Lotus" title="Ask Lotus (Enter)" className={`w-8 h-8 shrink-0 rounded-full bg-[var(--color-accent-fill)] hover:bg-[var(--color-accent-fill-hover)] text-white inline-flex items-center justify-center ${focusRing}`}><ArrowUp className="w-4 h-4" /></button>
        </> : <IconBtn label="Dictate" onClick={p.onDictate}><Mic className="w-4 h-4" /></IconBtn>}
      </form>
      {(saved ?? p.notice) ? <p role="status" className="-mt-1 px-3 text-[11px] text-[var(--is-muted)]">{saved ?? p.notice}</p>
        : text.trim() && <p className="-mt-1 px-3 text-[11px] text-[var(--is-muted)]">Enter asks Lotus · Ctrl+Enter keeps it in {thoughtLabel(thoughtTarget(text, p.thoughtTo).to)}</p>}
    </div>
  );
};

/** Choose the quick buttons: up to six, in the order you tick them. */
const PinEditor: React.FC<{ all: PinOption[]; chosen: string[]; onDone: (ids: string[]) => void }> = ({ all, chosen, onDone }) => {
  const [ids, setIds] = useState(chosen);
  const toggle = (id: string) => setIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= MAX_PINS ? cur : [...cur, id]));
  return (
    <div className="px-3 pt-3 pb-3 flex flex-col gap-2" role="dialog" aria-label="Choose quick buttons">
      <div className="flex items-center justify-between px-1">
        <div>
          <p className="text-[14px] font-semibold text-[var(--is-text)]">Quick buttons</p>
          <p className="text-[11px] text-[var(--is-muted)]">Pick up to {MAX_PINS}. {ids.length} chosen.</p>
        </div>
        <Pill primary onClick={() => onDone(ids)}>Done</Pill>
      </div>
      <ul className="max-h-[300px] overflow-y-auto grid grid-cols-2 gap-1">
        {all.map((o) => {
          const on = ids.includes(o.id);
          const I = pinIcon(o.id);
          return (
            <li key={o.id}>
              <button type="button" aria-pressed={on} title={o.hint} onClick={() => toggle(o.id)} disabled={!on && ids.length >= MAX_PINS}
                className={`w-full h-9 px-2.5 rounded-[10px] flex items-center gap-2 text-left text-[12px] disabled:opacity-40 ${focusRing} ${on ? 'bg-[var(--is-raised-hover)] text-[var(--is-text)] font-semibold' : 'text-[var(--is-muted)] hover:bg-[var(--is-raised)]'}`}>
                <I className="w-4 h-4 shrink-0" /><span className="flex-1 truncate">{o.label}</span>
                {on && <span className="text-[11px] tabular-nums text-[var(--color-accent-vibrant)]">{ids.indexOf(o.id) + 1}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/** All the buttons you can pin: Lotus's own, then your skills and routines. */
export function pinOptions(skills: { id: string; name: string }[], routines: { id: string; name: string }[]): PinOption[] {
  return [
    ...ACTIONS.map((a) => ({ id: a.id, label: a.label, hint: a.hint })),
    ...skills.map((s) => ({ id: `skill:${s.id}`, label: s.name, hint: `Ask Lotus using your skill “${s.name}”` })),
    ...routines.map((r) => ({ id: `routine:${r.id}`, label: r.name, hint: `Run your routine “${r.name}” now` })),
  ];
}

export const pinsFrom = (ids: string[], all: PinOption[]): PinOption[] => ids.map((id) => all.find((o) => o.id === id) ?? (actionById(id) ? { id, label: actionById(id)!.label, hint: actionById(id)!.hint } : null)).filter((x): x is PinOption => !!x);

