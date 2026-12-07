import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Check, Mic, X } from 'lucide-react';
import { emitEvent, invokeNative, onEvent } from '../lib/bus';
import { applyThemeToDocument } from '../styles/theme';
import { Mascot } from './Mascot';
import { IslandChat, IslandChatHandle } from './IslandChat';
import { ApprovalCard } from './ApprovalCard';
import { useActivity, useAgents, useCoreRuns } from './hooks';
import { runActivities } from './runs';
import { WorkView, wordOf } from './WorkView';
import { Activity, Mood, loadIsland, mainSettings, saveIsland } from './state';
import { onCoreEvent, rpc } from '../lib/core';
import { answerAsk, decideStep } from '../lib/agent';
import { describeAllow } from '../lib/allowRules';
import { kv } from '../lib/store';
import { AgentFace } from '../components/common/AgentFace';
import { droppedFiles, dragHasFiles } from '../lib/fileDrop';
import { openExternal, revealPath } from '../lib/open';
import { speak, transcribe } from '../voice/voice';
import { isTauri } from '../lib/http';
import { FLOAT_GAP, MAC_TOP, islandLook, pillRadius } from './look';
import { Pill, Ring } from './parts';
import { Home, pinOptions, pinsFrom } from './Home';
import { DropZones, ShelfView, type DropZone } from './ShelfView';
import { ClipPeek, FocusDone } from './ClipPeek';
import { clipPrompt, clipWorthShowing, type ClipActionId } from './clip';
import { FOCUS_KEY, Focus, focusLabel, focusLeft, focusMore, focusPause, focusResume, focusStart } from './focus';
import { nextUp } from './nextUp';
import { askPrompt, isAudio, isLongTarget, type ShelfTarget, type UsePage } from './shelfRules';
import { shelf, useAutoPause, useBoard, useCalendar, useNowPlaying, type ShelfItem } from './sources';
import { CallDone, CallOffer, PinBtn, Prompter } from './Prompter';
import { keepRecent, timedLines, transcriptText, type PromptLine, type Who } from './teleprompter';
import { startLive } from './live';
import { fetchLyrics, lyricLines, type LrcLine } from './lyrics';
import { useCallNow } from './calls';
// 0.26
import { ClipsView, TranslateCard, type ClipAct, type TranslateState } from './ClipsView';
import { CLIP_HISTORY_KEY, addClip, clearClips, parseClips, removeClip, toggleClipPin, type ClipEntry } from './clipHistory';
import { addSnippet, isLink, removeSnippet, type Snippet } from './snippets';
import { doneNotice, justFinished, shouldNotify } from './longJobs';
import { keptMessage } from './thoughts';
import { islandChatModel } from './IslandChat';
import { llm } from '../services/llm';
import { cleanModelText, translatePrompt } from '../voice/studio';
import { agentName } from './hooks';

/**
 * The island. 0.25: always a floating pill just below the top centre of the screen (never joined to the
 * edge), black, white or frosted glass that really blurs what's behind it on Windows (look.ts).
 * One accent, the app's; Petal keeps its pink face.
 *
 * It is not there unless something is happening, or you reach for it:
 *   - push the mouse to the top centre of the screen (or hover the pill): the home opens, with what is
 *     running, now playing, a focus timer, next up, the shelf, your quick buttons and a note box
 *   - work in progress: a slim pill (Petal, a number, a ring); an update peeks open for a moment
 *   - a question or permission request from an agent: the answer buttons are right there
 *   - voice: while Lotus speaks or listens
 *   - drag a file to the top: drop zones (keep, ask, convert, use in)
 *   - copy some text (if turned on): a few things Lotus can do with it
 *   - the quick chat, when you summon it (Ctrl+Alt+Space / tray / Ask)
 *   - 0.25 the teleprompter: what Lotus says aloud, line by line; the lyrics of the song playing; the live
 *     transcript of a call (asked first, when a call starts)
 * The × hides it until the next new event. 0.25: the pin keeps it open.
 */

type Ask = { runId: string; askId: string; question: string; options: string[] };
type Perm = { runId: string; stepId: string; text: string; always?: string };
type VoiceState = 'idle' | 'speaking' | 'listening' | 'transcribing';

import { CLOSE_MS, CONTENT_IN_DELAY_MS, CONTENT_IN_MS, CONTENT_OUT_MS, FOLD, OPEN_MS, SPRING, brief, concentric } from './motion';
const DONE_MS = 4000;
/** 0.23.1: a woken island folds away this fast after the mouse leaves it (or never reaches it). */
const FOLD_AFTER_LEAVE = 260, FOLD_UNTOUCHED = 1100;
const reduceMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const CLIP_MS = 8000;
/** macOS: 0.25: the pill floats just below the menu bar and notch (⚠️ not yet seen on a real Mac). */
const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
/** Real blur behind the frosted glass is drawn by Windows (src-tauri/src/island.rs island_shape). */
const WIN = typeof navigator !== 'undefined' && /Win/.test(navigator.platform);
/** The slim pill. */
const COMPACT = { w: 200, h: 34 };
/** The teleprompter's last line stays this long after Lotus stops talking. */
const SAY_LINGER = 2600;
/** 0.24.3: the slim pill's glyph sits concentric with its round ends; so does the peek's face. */
const PILL_INSET = concentric(34, 22);
const PEEK_GLYPH = 32, PEEK_INSET = concentric(56, 32);
/** 0.24.1: room around the glass pill inside its window (px). */
const GLASS_PAD = 2;

const systemDark = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;
const appDark = () => { const a = mainSettings().appearance; return a === 'auto' ? systemDark() : a === 'dark'; };
const loadFocus = (): Focus | null => { try { return JSON.parse(kv.getItem(FOCUS_KEY) || 'null'); } catch { return null; } };
const saveFocus = (f: Focus | null) => { try { if (f) kv.setItem(FOCUS_KEY, JSON.stringify(f)); else kv.removeItem(FOCUS_KEY); } catch { /* memory only */ } };

export const Island: React.FC = () => {
  const [settings, setSettings] = useState(loadIsland);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMounted, setChatMounted] = useState(false);
  const [hasChat, setHasChat] = useState(false);
  const [chatMood, setChatMood] = useState<Mood>('idle');
  const [dismissed, setDismissed] = useState<string>('');
  const [hovered, setHovered] = useState(false);
  const [woken, setWoken] = useState(false);
  const [typing, setTyping] = useState(false);
  const [asks, setAsks] = useState<Ask[]>([]);
  const [perms, setPerms] = useState<Perm[]>([]);
  const [voice, setVoice] = useState<VoiceState>('idle');
  const [typed, setTyped] = useState('');
  const [hue, setHue] = useState(() => Number(kv.getItem('lotus.petal.hue')) || 330);
  const [dark, setDark] = useState(appDark);
  // 'auto': what Lotus is doing when it is busy, else the menu. 'menu': the menu (home). 'shelf'.
  const [view, setView] = useState<'auto' | 'menu' | 'shelf' | 'clips'>('auto');
  // 0.26: clipboard history, Quick translate, a conversion's progress.
  const [clips, setClipsState] = useState<ClipEntry[]>(() => parseClips(kv.getItem(CLIP_HISTORY_KEY)));
  const [clipStatus, setClipStatus] = useState<string | null>(null);
  const [tr, setTr] = useState<TranslateState | null>(null);
  const [trCopied, setTrCopied] = useState(false);
  const [shelfProgress, setShelfProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [shelfItems, setShelfItems] = useState<ShelfItem[]>([]);
  const [shelfSel, setShelfSel] = useState<string | null>(null);
  const [shelfStatus, setShelfStatus] = useState<string | null>(null);
  const [shelfBusy, setShelfBusy] = useState<string | null>(null);
  const [clip, setClip] = useState<string | null>(null);
  const [focus, setFocusState] = useState<Focus | null>(loadFocus);
  const [focusDone, setFocusDone] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [skills, setSkills] = useState<{ id: string; name: string }[]>([]);
  const [now, setNow] = useState(Date.now());
  /** 0.23.1: the open/close animation (see below). */
  const [phase, setPhase] = useState<'closed' | 'opening' | 'open' | 'closing'>('closed');
  const activity = useActivity();
  const agents = useAgents(settings.agents);
  const chat = useRef<IslandChatHandle>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const entered = useRef(false);
  const coreRuns = useCoreRuns();
  /** 0.25: Windows really blurs the desktop behind the frosted glass (answered by the app shell). */
  const [realBlur, setRealBlur] = useState(false);
  // 0.25 teleprompter: what Lotus is saying (timed lines) and until when to show it.
  const [said, setSaid] = useState<PromptLine[]>([]);
  const [sayUntil, setSayUntil] = useState(0);
  const [promptHidden, setPromptHidden] = useState(false);
  // 0.25 live captions: lyrics of the song playing, or a call's transcript.
  const [caption, setCaption] = useState<null | { kind: 'lyrics' | 'call'; title: string; started: number; app?: string; online?: boolean; song?: string }>(null);
  const [capLines, setCapLines] = useState<PromptLine[]>([]);
  const [capNote, setCapNote] = useState<string | null>(null);
  const [callAsked, setCallAsked] = useState(0);
  const [callNote, setCallNote] = useState<string | null>(null);
  const [callDone, setCallDone] = useState<null | { app: string; lines: PromptLine[]; started: number }>(null);
  const liveStop = useRef<(() => void) | null>(null);
  const lrc = useRef<LrcLine[] | null>(null);
  const [pnow, setPnow] = useState(Date.now());

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const setClips = useCallback((fn: (l: ClipEntry[]) => ClipEntry[]) => setClipsState((cur) => { const next = fn(cur); try { kv.setItem(CLIP_HISTORY_KEY, JSON.stringify(next)); } catch { /* memory only */ } return next; }), []);
  const look = islandLook(dark, settings.surface, MAC, realBlur);
  const pinned = settings.pinned && settings.enabled;
  const togglePin = useCallback(() => setSettings(saveIsland({ pinned: !loadIsland().pinned })), []);
  const setFocus = useCallback((f: Focus | null) => { setFocusState(f); saveFocus(f); }, []);
  const flash = useCallback((m: string) => { setNotice(m); setTimeout(() => setNotice((cur) => (cur === m ? null : cur)), 3200); }, []);

  useEffect(() => {
    const sync = (e: StorageEvent) => { if (e.key === 'lotus.island.v1') setSettings(loadIsland()); if (!e.key || e.key === 'lotus.settings.v1') setDark(appDark()); };
    const mq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)') : null;
    const sys = () => setDark(appDark());
    window.addEventListener('storage', sync);
    mq?.addEventListener('change', sys);
    return () => { window.removeEventListener('storage', sync); mq?.removeEventListener('change', sys); };
  }, []);
  // The accent has a brighter variant on black; follow the island's own surface, not the main window's.
  useEffect(() => { applyThemeToDocument(mainSettings().palette as never, 'jakarta', 'md', look.dark); }, [look.dark]);

  // Lotus's own agents: questions and permission requests, from any window's runs.
  useEffect(() => onCoreEvent((raw) => {
    const e = raw as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (e.type !== 'agent') return;
    if (e.kind === 'ask') setAsks((l) => [...l, { runId: e.runId, askId: e.askId, question: e.question, options: e.options ?? [] }]);
    else if (e.kind === 'answered') setAsks((l) => l.filter((a) => !(a.runId === e.runId && a.askId === e.askId)));
    else if (e.kind === 'step') {
      if (e.step?.status === 'waiting') setPerms((l) => (l.some((p) => p.stepId === e.step.id) ? l : [...l, { runId: e.runId, stepId: e.step.id, text: e.step.ask ?? e.step.label, always: e.step.always }]));
      else setPerms((l) => l.filter((p) => p.stepId !== e.step?.id));
    } else if (e.kind === 'done' || e.kind === 'error') {
      setAsks((l) => l.filter((a) => a.runId !== e.runId));
      setPerms((l) => l.filter((p) => p.runId !== e.runId));
    }
  }), []);

  const openChat = useCallback(() => { setChatMounted(true); setChatOpen(true); setDismissed(''); setWoken(false); void invokeNative('island_focus'); setTimeout(() => chat.current?.focusInput(), 80); }, []);
  /** Opens the quick chat and runs `fn` once it is there. */
  const withChat = useCallback((fn: (c: IslandChatHandle) => void) => { openChat(); const go = (n: number) => (chat.current ? fn(chat.current) : n > 0 && setTimeout(() => go(n - 1), 60)); setTimeout(() => go(20), 60); }, [openChat]);

  useEffect(() => {
    const offs: (() => void)[] = [];
    void onEvent('island:toggle', () => setChatOpen((v) => { if (!v) openChat(); return !v; })).then((u) => offs.push(u));
    void onEvent('island:open-chat', openChat).then((u) => offs.push(u));
    void onEvent('island:dictate', () => withChat((c) => setTimeout(() => c.toggleDictation(), 90))).then((u) => offs.push(u));
    void onEvent<VoiceState>('voice:state', (s) => setVoice(s)).then((u) => offs.push(u));
    // 0.25: what Lotus starts saying aloud, for the teleprompter (src/voice/voice.ts announceSay).
    void onEvent<{ id: number; text: string; ms: number; at: number }>('voice:say', (e) => {
      if (!e?.text) return;
      const at = Date.now();
      setSaid((l) => [...keepRecent(l, at, 6).filter((x) => x.at < at), ...timedLines(e.id, e.text, at, e.ms)]);
      setSayUntil(at + e.ms + SAY_LINGER);
    }).then((u) => offs.push(u));
    void onEvent<number>('petal:hue', (h) => setHue(h)).then((u) => offs.push(u));
    // 0.23: the mouse touched the top centre of the screen (src-tauri/src/island.rs).
    void onEvent('island:wake', () => { setWoken((was) => { if (!was) { setView('auto'); entered.current = false; } return true; }); setDismissed(''); }).then((u) => offs.push(u));
    // 0.23: you copied text (only sent while "Offer actions for copied text" is on; never from password managers).
    // 0.26: kept in the clipboard history too, when that's on (the peek only shows with "Offer actions" on).
    void onEvent<{ text: string }>('island:clip', (c) => {
      if (!c?.text) return;
      const st = settingsRef.current;
      if (st.clipHistory) setClips((l) => addClip(l, c.text, Date.now()));
      if (st.clipboard && clipWorthShowing(c.text)) { setClip(c.text); setDismissed(''); }
    }).then((u) => offs.push(u));
    // 0.26: Ctrl+Alt+L: translate what's selected in the app in front (or what you copied).
    void onEvent('island:translate', () => { if (settingsRef.current.quickTranslate && settingsRef.current.enabled) void translateNow(); }).then((u) => offs.push(u));
    // 0.23: "Focus" on a task card in the main window.
    void onEvent<{ id: string; title: string }>('island:focus', (t) => { setFocus(focusStart(loadIsland().focusMinutes, Date.now(), t)); setFocusDone(false); setView('auto'); setWoken(true); }).then((u) => offs.push(u));
    return () => offs.forEach((o) => o());
  }, [openChat, withChat, setFocus]);

  // Tell the app shell whether to watch the top edge (and for copied text).
  // 0.26: also for the clipboard history, and how long the mouse rests at the top first.
  const dwell = settings.wakeDelay === 'quick' ? 2 : settings.wakeDelay === 'slow' ? 6 : 3;
  useEffect(() => { void invokeNative('island_watch', { wake: settings.enabled && settings.wake, clipboard: settings.enabled && (settings.clipboard || settings.clipHistory), dwell }).catch(() => undefined); }, [settings.enabled, settings.wake, settings.clipboard, settings.clipHistory, dwell]);

  // ── What to show ─────────────────────────────────────────────────────────
  const claude = agents.queue[0];
  const ask = asks[0];
  const perm = perms[0];
  // Windows' own lines, then Lotus's agent runs they don't already show, then Claude Code sessions at work.
  const items = useMemo<Activity[]>(() => [
    ...activity.items,
    ...runActivities(coreRuns, activity.items, Date.now()),
    ...(settings.agents ? agents.sessions.filter((x) => x.state === 'working').map((x) => ({ id: `cc-${x.id}`, kind: 'build' as const, label: x.project ? `Working in ${x.project}` : 'Working', kicker: agentName(x.source) })) : []),
  ], [activity.items, coreRuns, agents.sessions, settings.agents]);
  const running = items.filter((a) => !a.done);
  const finished = items.filter((a) => a.done);
  const head: Activity | undefined = running[0] ?? finished[finished.length - 1];
  const agentRows = running.slice(1).filter((a) => a.agent);
  // When each line was first seen, for "3 min" on the work view.
  const firstSeen = useRef(new Map<string, number>());
  for (const a of items) if (!firstSeen.current.has(a.id)) firstSeen.current.set(a.id, Date.now());
  // 0.26: a notification when a long job ends (and you're not looking at Lotus).
  const wasRunning = useRef(new Map<string, Activity>());
  useEffect(() => {
    const done = justFinished(wasRunning.current, items);
    wasRunning.current = new Map(items.filter((a) => !a.done).map((a) => [a.id, a]));
    if (!done.length || !settings.notifyAfter || !isTauri) return;
    void invokeNative<boolean>('lotus_focused').catch(() => false).then((focused) => {
      for (const a of done) {
        const started = firstSeen.current.get(a.id);
        if (!shouldNotify(started, Date.now(), settings.notifyAfter, !!focused)) continue;
        const n = doneNotice(a, Date.now() - (started ?? Date.now()));
        void invokeNative('notify_done', { title: n.title, body: n.body }).catch(() => undefined);
      }
    });
  }, [items, settings.notifyAfter]);
  const left = focus ? focusLeft(focus, now) : 0;
  type Mode = 'hidden' | 'pill' | 'home' | 'ask' | 'perm' | 'claude' | 'chat' | 'clip' | 'drop' | 'focus-done' | 'prompter' | 'call-offer' | 'call-done' | 'translate';
  // A key for "the thing on screen", so × hides only that and the next new thing shows again.
  const key = claude ? `c${claude.requestId}` : ask ? `a${ask.askId}` : perm ? `p${perm.stepId}` : voice !== 'idle' ? `v${voice}` : head ? `h${head.id}${head.done ? 'd' : ''}` : focus ? 'focus' : '';
  const on = settings.enabled;
  // 0.25: a call started (and this one wasn't asked about yet), the teleprompter.
  const callNow = useCallNow(on && (settings.callOffer || caption?.kind === 'call' || settings.autoPause));
  // 0.26: music also pauses while another app's call is on (Zoom, Teams, Discord…).
  useAutoPause(settings.autoPause, !!callNow);
  const offerCall = !!callNow && callNow.since !== callAsked && !caption && settings.callOffer;
  const saying = settings.prompter && said.length > 0 && (voice === 'speaking' || pnow < sayUntil);
  const prompting = !!caption || saying;
  const mode: Mode = chatOpen ? 'chat' : claude ? 'claude' : ask ? 'ask' : perm ? 'perm'
    : !on ? 'hidden'
      : focusDone ? 'focus-done'
        : dragging ? 'drop'
          : offerCall ? 'call-offer'
            : callDone ? 'call-done'
              : tr ? 'translate'
              : clip ? 'clip'
                : prompting && view === 'auto' && (!promptHidden || woken || pinned) ? 'prompter'
                  : woken || pinned || (hovered && !!key) ? 'home'
                    : key && key !== dismissed ? 'pill' : 'hidden';
  const mood: Mood = mode === 'ask' || mode === 'perm' || mode === 'claude' ? 'alert' : voice === 'listening' ? 'listening' : voice === 'speaking' ? 'speaking'
    : mode === 'chat' ? chatMood : running.length ? 'thinking' : head?.done ? 'happy' : 'idle';

  // Like the Dynamic Island, an update (something starts or finishes) shows more for a moment.
  const [peek, setPeek] = useState(false);
  const peekKey = `${head?.id ?? ''}${head?.done ? 'd' : ''}`;
  useEffect(() => {
    if (!peekKey) return;
    setPeek(true);
    const t = setTimeout(() => setPeek(false), 2600);
    return () => clearTimeout(t);
  }, [peekKey]);

  // "Done" lines leave on their own.
  useEffect(() => {
    if (running.length || !head?.done) return;
    const t = setTimeout(() => setDismissed(`h${head.id}d`), DONE_MS);
    return () => clearTimeout(t);
  }, [head?.id, head?.done, running.length]);

  // The clock ticks while a focus timer runs (and for "in 18 min" on the home).
  // 0.23.1: every second too while the work view shows how long something has taken.
  const workTick = mode === 'home' && !!head && !head.done && view === 'auto';
  useEffect(() => {
    if (!focus || focus.since === null) { if (mode !== 'home') return; }
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), (focus && focus.since !== null) || workTick ? 1000 : 30_000);
    return () => clearInterval(t);
  }, [focus, mode, workTick]);
  useEffect(() => { if (focus && focus.since !== null && left <= 0) { setFocusDone(true); setDismissed(''); } }, [focus, left]);

  // A woken island that the mouse never enters, or leaves, folds away (not while you type, 0.25: or pinned).
  useEffect(() => {
    if (!woken || hovered || pinned) return;
    const t = setTimeout(() => { if (!typing) { setWoken(false); setView('auto'); } }, entered.current ? FOLD_AFTER_LEAVE : FOLD_UNTOUCHED);
    return () => clearTimeout(t);
  }, [woken, hovered, typing, pinned]);
  // The copied-text peek leaves on its own unless you hover it.
  useEffect(() => {
    if (!clip || hovered) return;
    const t = setTimeout(() => setClip(null), CLIP_MS);
    return () => clearTimeout(t);
  }, [clip, hovered]);

  // ── Data for the home ───────────────────────────────────────────────────
  const homeOpen = mode === 'home';
  const [media, mediaControl] = useNowPlaying(settings.media && (homeOpen || mode === 'pill' || caption?.kind === 'lyrics'));
  const board = useBoard(homeOpen);
  const cal = useCalendar(settings.calendarUrl);
  const next = useMemo(() => nextUp({ now, tasks: board.tasks, routines: board.routines, events: cal.events }), [now, board, cal.events]);
  const refreshShelf = useCallback(() => void shelf.list().then(setShelfItems).catch(() => undefined), []);
  useEffect(() => { if (homeOpen) refreshShelf(); }, [homeOpen, refreshShelf]);
  useEffect(() => { if (homeOpen) void rpc<{ id: string; name: string; enabled?: boolean }[]>('skills_list').then((l) => setSkills((l ?? []).filter((s) => s.enabled !== false).map((s) => ({ id: s.id, name: s.name })))).catch(() => undefined); }, [homeOpen]);
  const allPins = useMemo(() => pinOptions(skills, board.routines.map((r) => ({ id: r.id, name: r.name }))), [skills, board.routines]);
  const pins = pinsFrom(settings.pins, allPins);

  // ── Files dragged to the island ─────────────────────────────────────────
  useEffect(() => {
    if (!on || mode === 'chat') return;
    let depth = 0;
    const enter = (e: DragEvent) => { if (!dragHasFiles(e.dataTransfer?.types)) return; depth++; setDragging(true); };
    const over = (e: DragEvent) => { if (!dragHasFiles(e.dataTransfer?.types)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; };
    const leave = (e: DragEvent) => { if (!dragHasFiles(e.dataTransfer?.types)) return; depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const drop = (e: DragEvent) => {
      depth = 0; setDragging(false);
      if (!dragHasFiles(e.dataTransfer?.types) || e.defaultPrevented) return;
      e.preventDefault();
      void droppedFiles(e.dataTransfer).then((f) => takeFiles(f, 'keep'));
    };
    window.addEventListener('dragenter', enter); window.addEventListener('dragover', over); window.addEventListener('dragleave', leave); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, [on, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // 0.26: a conversion's progress, from the core.
  useEffect(() => onCoreEvent((raw) => {
    const e = raw as { type?: string; name?: string; progress?: number; done?: boolean };
    if (e.type !== 'shelf' || !e.name || e.done || typeof e.progress !== 'number') return;
    setShelfProgress((cur) => (cur === null ? cur : e.progress!));
    activity.put({ id: `shelf-${e.name}`, kind: 'download', kicker: 'Shelf', label: `Converting ${e.name}`, progress: e.progress });
  }), [activity.put]); // eslint-disable-line react-hooks/exhaustive-deps

  const takeFiles = async (files: File[], zone: DropZone) => {
    if (!files.length) return;
    setWoken(true);
    if (zone === 'ask') { withChat((c) => void c.ask(askPrompt(files[0].name), files)); }
    const kept: ShelfItem[] = [];
    for (const f of files) { try { kept.push(await shelf.add(f)); } catch (e) { setShelfStatus((e as Error).message); } }
    refreshShelf();
    if (zone === 'ask') return;
    setView('shelf');
    setShelfSel(zone === 'keep' ? null : kept[0]?.name ?? null);
    if (kept.length) setShelfStatus(zone === 'keep' ? `Kept ${kept.length === 1 ? kept[0].name : `${kept.length} files`} on the shelf.` : zone === 'convert' ? 'Pick what to turn it into.' : 'Pick where to use it.');
  };
  const dropOnZone = (z: DropZone, e: React.DragEvent) => { setDragging(false); void droppedFiles(e.dataTransfer).then((f) => takeFiles(f, z)); };

  const shelfActs = {
    ask: (it: ShelfItem) => { void shelf.file(it).then((f) => withChat((c) => void c.ask(askPrompt(it.name), [f]))).catch((e) => setShelfStatus((e as Error).message)); },
    convert: async (it: ShelfItem, to: ShelfTarget) => {
      setShelfBusy(it.name); setShelfProgress(isLongTarget(it.name, to) ? 0 : null);
      setShelfStatus(to === 'small' ? `Making a smaller copy of ${it.name}…` : `Turning ${it.name} into ${to.toUpperCase()}…`);
      // 0.26: the pill shows the progress too, so you can close the island and keep working.
      const actId = `shelf-${it.name}`;
      activity.put({ id: actId, kind: 'download', kicker: 'Shelf', label: `Converting ${it.name}`, progress: isLongTarget(it.name, to) ? 0 : undefined });
      try {
        const out = await shelf.convert(it.name, to);
        setShelfStatus(`Saved ${out.name} on the shelf.`); setShelfSel(out.name); refreshShelf();
        activity.put({ id: actId, kind: 'download', kicker: 'Shelf', label: `Saved ${out.name}`, done: true });
      } catch (e) {
        const msg = (e as Error).message;
        setShelfStatus(/stopped|abort/i.test(msg) ? 'Stopped.' : msg);
        activity.put({ id: actId, kind: 'download', kicker: 'Shelf', label: /stopped|abort/i.test(msg) ? 'Stopped' : 'Could not convert it', done: true });
      } finally { setShelfBusy(null); setShelfProgress(null); }
    },
    transcribe: async (it: ShelfItem) => {
      setShelfBusy(it.name); setShelfStatus(`Writing down what is said in ${it.name}…`);
      let temp: string | null = null;
      try {
        let src = it;
        if (!/\.wav$/i.test(it.name)) { const w = await shelf.convert(it.name, 'wav'); temp = w.name; src = w; }
        const text = (await transcribe(await shelf.file(src))).trim();
        if (!text) throw new Error(`No speech found in ${it.name}.`);
        const stem = it.name.replace(/\.[^.]+$/, '');
        const out = await shelf.add(new File([text], `${stem} (text).txt`, { type: 'text/plain' }));
        try { await navigator.clipboard.writeText(text); } catch { /* the window may not have focus */ }
        setShelfStatus(`Saved ${out.name} on the shelf and copied the text.`); setShelfSel(out.name);
      } catch (e) { setShelfStatus((e as Error).message); }
      finally { if (temp) await shelf.remove(temp).catch(() => undefined); setShelfBusy(null); refreshShelf(); }
    },
    use: (it: ShelfItem, page: UsePage) => { void emitEvent('main:files', { page, names: [it.name] }); void invokeNative('open_main', { view: page }); setShelfStatus(`Sent ${it.name} to ${page[0].toUpperCase()}${page.slice(1)}.`); },
    reveal: (it: ShelfItem) => { void shelf.path(it.name).then((p) => (p ? revealPath(p) : undefined)).catch((e) => setShelfStatus((e as Error).message)); },
    // 0.26: stop a conversion, drag a file out, copy a file.
    cancel: (it: ShelfItem) => { void rpc('shelf_cancel', { name: it.name }).catch(() => undefined); },
    drag: (it: ShelfItem) => { void shelf.path(it.name).then((p) => (p ? invokeNative('shelf_drag', { paths: [p] }) : undefined)).catch((e) => setShelfStatus(String((e as Error).message ?? e))); },
    copy: (it: ShelfItem) => {
      void shelf.path(it.name).then((p) => { if (!p) throw new Error(`${it.name} is no longer on the shelf.`); return invokeNative('clip_set_files', { paths: [p] }); })
        .then(() => setShelfStatus(`Copied ${it.name}. Paste it in another app with Ctrl+V.`)).catch((e) => setShelfStatus(String((e as Error)?.message ?? e)));
    },
    remove: (it: ShelfItem) => { void shelf.remove(it.name).then(() => { setShelfSel(null); refreshShelf(); }).catch((e) => setShelfStatus((e as Error).message)); },
  };
  // Screenshots and previews in a plain browser.
  useEffect(() => { (window as unknown as Record<string, unknown>).__islandDropDemo = () => void takeFiles([new File(['x'.repeat(48_213)], 'Interview with Ana.m4a', { type: 'audio/mp4' }), new File(['x'.repeat(912_000)], 'Quarterly report.pdf', { type: 'application/pdf' })], 'convert'); }); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Quick buttons, notes, copied text, focus ────────────────────────────
  const clipboardText = async (): Promise<string> => {
    const native = await invokeNative<string | null>('clip_text').catch(() => null);
    if (native) return native;
    try { return await navigator.clipboard.readText(); } catch { return ''; }
  };
  const runAction = async (id: string) => {
    const page = (v: string) => void invokeNative('open_main', { view: v });
    if (id === 'ask') return openChat();
    if (id === 'dictate') return withChat((c) => setTimeout(() => c.toggleDictation(), 90));
    if (id === 'call') { void emitEvent('main:call'); return page('voice'); }
    if (id === 'image') return page('images');
    if (id === 'work' || id === 'video' || id === 'tasks') return page(id);
    if (id === 'focus') { if (!focus) setFocus(focusStart(settings.focusMinutes, Date.now())); return; }
    // 0.26
    if (id === 'screen') return askAboutScreen();
    if (id === 'translate') return void translateNow(false);
    if (id === 'clips') { if (!settings.clipHistory) return flash('Turn on the clipboard history in Settings → Island first.'); setClipStatus(null); setView('clips'); return; }
    if (id === 'clip-summary' || id === 'read-clip') {
      const t = (await clipboardText()).trim();
      if (!t) return flash('Copy some text first.');
      if (id === 'read-clip') { void speak(t).catch((e) => flash((e as Error).message)); return flash('Reading what you copied…'); }
      return withChat((c) => void c.ask(clipPrompt('summarise', t, settings.translateTo)));
    }
    if (id.startsWith('skill:')) { const s = skills.find((x) => `skill:${x.id}` === id); return withChat((c) => c.prefill(`Use my “${s?.name ?? 'skill'}” skill: `)); }
    if (id.startsWith('routine:')) {
      const r = board.routines.find((x) => `routine:${x.id}` === id);
      try { await rpc('routine_run', { id: id.slice(8) }); flash(`Running “${r?.name ?? 'routine'}”. The result is in Automate → Automations → On a schedule.`); } catch (e) { flash((e as Error).message); }
    }
  };
  const remember = async (text: string): Promise<string> => {
    const at = Date.now();
    try {
      await rpc('memories_put', { items: [{ id: `mem-${at.toString(36)}`, kind: 'memory', text, source: 'user', uses: 0, ts: at, updated: at, tier: 'long', chatId: null, lastUsed: null }] });
      void emitEvent('memory:changed');
      return 'Kept in memory. Lotus will remember it.';
    } catch (e) { return `Couldn't save: ${(e as Error).message}`; }
  };
  const addTask = async (title: string): Promise<string> => {
    try { await rpc('task_add', { id: `task-${Date.now().toString(36)}`, title, assignee: 'me', status: 'todo' }); return 'Added to your tasks (To do).'; }
    catch (e) { return `Couldn't add it: ${(e as Error).message}`; }
  };
  // 0.26: a thought into the notes file (Lotus Studio/Notes).
  const keepNote = async (text: string): Promise<string> => {
    try { await rpc('notes_append', { text, file: settings.notesFile }); return keptMessage('notes', settings.notesFile); }
    catch (e) { return `Couldn't save: ${(e as Error).message}`; }
  };
  /** Text onto the clipboard: through the app shell first (the island may not have focus). */
  const copyText = async (t: string): Promise<boolean> => {
    try { await invokeNative('clip_set_text', { text: t }); return true; } catch { /* not Windows */ }
    try { await navigator.clipboard.writeText(t); return true; } catch { return false; }
  };
  const copySnippet = async (sn: Snippet) => {
    if (isLink(sn.text)) { void openExternal(sn.text.trim()); return flash(`Opened ${sn.label}.`); }
    flash((await copyText(sn.text)) ? `Copied “${sn.label}”. Paste it with Ctrl+V.` : 'Couldn\'t copy it.');
  };
  const saveSnippets = (list: Snippet[]) => setSettings(saveIsland({ snippets: list }));
  const addSnippetFromClipboard = async () => {
    const t = (await clipboardText()).trim();
    if (!t) return flash('Copy some text or a link first.');
    const next = addSnippet(loadIsland().snippets, t);
    if (next === loadIsland().snippets) return flash('That one is saved already, or you have 12 snippets.');
    saveSnippets(next); flash('Saved as a snippet.');
  };
  // 0.26: Quick translate. `selection`: copy what's selected in the app in front first (Ctrl+Alt+L).
  const trRun = useRef(0);
  const translateInto = async (text: string, to: string) => {
    const run = ++trRun.current;
    setTr({ text, to, result: null, busy: true, error: null }); setTrCopied(false); setDismissed('');
    try {
      const model = await islandChatModel();
      if (!model) throw new Error('Translating needs a chat model. Get one in Chat first.');
      const r = await llm.chatOnce([{ role: 'user', content: translatePrompt(to, text.slice(0, 6000)) }], { model, temperature: 0.2 });
      const out = cleanModelText(r.content);
      if (run === trRun.current) setTr({ text, to, result: out || null, busy: false, error: out ? null : 'The model gave an empty answer. Try again, or pick another model for the island.' });
    } catch (e) { if (run === trRun.current) setTr({ text, to, result: null, busy: false, error: (e as Error).message }); }
  };
  async function translateNow(selection = true) {
    const sel = selection ? await invokeNative<string | null>('copy_selection').catch(() => null) : null;
    const t = (sel ?? await clipboardText()).trim();
    if (!t) { setWoken(true); return flash('Select or copy some text first, then press Ctrl+Alt+L.'); }
    void translateInto(t, settingsRef.current.translateTo || 'English');
  }
  // 0.26: Ask about my screen. The island folds away first so it isn't in the picture.
  async function askAboutScreen() {
    if (!settings.screenAsk) return flash('Turn on “Ask about my screen” in Settings → Island first.');
    setWoken(false); setView('auto'); setDismissed(key);
    await invokeNative('island_hide').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 380));
    try {
      const shot = await rpc<{ png: string }>('screen_capture');
      const bytes = Uint8Array.from(atob(shot.png), (c) => c.charCodeAt(0));
      const file = new File([bytes], `My screen ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }).replace(':', '.')}.png`, { type: 'image/png' });
      withChat((c) => void c.attach([file], 'What do you see on my screen? '));
    } catch (e) { setWoken(true); flash(`Couldn't see the screen: ${(e as Error).message}`); }
  }
  const clipAct = async (a: ClipAct, c: ClipEntry) => {
    if (a === 'copy') { setClipStatus((await copyText(c.text)) ? 'Copied. Paste it with Ctrl+V.' : 'Couldn\'t copy it.'); return; }
    if (a === 'pin') return setClips((l) => toggleClipPin(l, c.id));
    if (a === 'remove') return setClips((l) => removeClip(l, c.id));
    if (a === 'snippet') { const next = addSnippet(loadIsland().snippets, c.text); saveSnippets(next); setClipStatus(next.length > loadIsland().snippets.length || next !== loadIsland().snippets ? 'Saved as a snippet. It is on the island’s home.' : 'That one is a snippet already.'); return; }
    if (a === 'translate') { setView('auto'); return void translateInto(c.text, settings.translateTo || 'English'); }
    setView('auto');
    withChat((ch) => void ch.ask(clipPrompt(a === 'summarise' ? 'summarise' : 'fix', c.text, settings.translateTo)));
  };

  const clipAction = (id: ClipActionId) => {
    const t = clip ?? '';
    setClip(null);
    if (id === 'read') { void speak(t).catch((e) => flash((e as Error).message)); return; }
    withChat((c) => void c.ask(clipPrompt(id, t, settings.translateTo)));
  };
  const focusAct = (a: 'pause' | 'resume' | 'stop') => setFocus(!focus || a === 'stop' ? null : a === 'pause' ? focusPause(focus, Date.now()) : focusResume(focus, Date.now()));
  const finishFocus = (more: boolean) => {
    setFocusDone(false);
    if (more && focus) return setFocus(focusMore(focus, 5, Date.now()));
    if (focus?.task) void rpc('task_move', { id: focus.task.id, status: 'done' }).catch(() => undefined);
    setFocus(null);
  };

  // 0.23.1: while Lotus is doing something, opening the island shows only that (Menu goes to the home).
  const busy = !!head;
  const workView = busy && view === 'auto';

  // ── 0.25: teleprompter, lyrics and calls ───────────────────────────────────
  // The teleprompter's clock: a few times a second while it shows, so the bright line follows the voice.
  useEffect(() => {
    if (!prompting) return;
    setPnow(Date.now());
    const t = setInterval(() => setPnow(Date.now()), 150);
    return () => clearInterval(t);
  }, [prompting]);
  // A new thing said shows the teleprompter again after × (× hides only what was on screen).
  useEffect(() => { if (voice === 'speaking') setPromptHidden(false); }, [voice]);
  // Old speech lines go once the teleprompter has folded away.
  useEffect(() => { if (!saying && said.length && !caption && voice === 'idle') { const t = setTimeout(() => setSaid([]), 600); return () => clearTimeout(t); } }, [saying, said.length, caption, voice]);

  const addCaption = useCallback((text: string, who: Who) => {
    const at = Date.now();
    setCapLines((l) => keepRecent([...l, ...timedLines(`${who}-${at}`, text, at, Math.min(4000, text.length * 55)).map((x) => ({ ...x, who }))], at, 200));
  }, []);
  const stopCaption = useCallback(() => { liveStop.current?.(); liveStop.current = null; lrc.current = null; setCaption(null); setCapLines([]); setCapNote(null); }, []);
  useEffect(() => () => liveStop.current?.(), []);
  const listenLive = (sources: ('system' | 'mic')[], pieceMs: number) => {
    liveStop.current?.();
    liveStop.current = startLive({ sources, pieceMs, onLine: addCaption, onError: (m) => setCapNote(m) });
  };
  const songOf = (m: { title: string; artist: string }) => `${m.artist} — ${m.title}`;
  const startLyrics = async () => {
    if (!media) return;
    if (caption?.kind === 'lyrics') { stopCaption(); return; }
    stopCaption();
    const song = songOf(media);
    setCaption({ kind: 'lyrics', title: `Lyrics · ${media.title}${media.artist ? ` · ${media.artist}` : ''}`, started: Date.now(), song });
    setView('auto'); setPromptHidden(false);
    if (settings.lyrics === 'online' && media.positionMs != null) {
      const l = await fetchLyrics(media.title, media.artist, media.lengthMs);
      if (l) { lrc.current = l; setCaption((c) => (c ? { ...c, online: true } : c)); setCapLines(lyricLines(l, media.positionMs ?? 0, Date.now(), song)); return; }
    }
    listenLive(['system'], 4000);
  };
  // Timed lyrics follow the song: re-timed on every report of where it is, fetched again for a new song.
  useEffect(() => {
    if (caption?.kind !== 'lyrics' || !media) return;
    const song = songOf(media);
    if (song !== caption.song) {
      setCaption((c) => (c ? { ...c, song, title: `Lyrics · ${media.title}${media.artist ? ` · ${media.artist}` : ''}` } : c));
      setCapLines([]);
      if (caption.online || settings.lyrics === 'online') {
        lrc.current = null;
        void fetchLyrics(media.title, media.artist, media.lengthMs).then((l) => { if (l) { liveStop.current?.(); liveStop.current = null; lrc.current = l; setCapLines(lyricLines(l, media.positionMs ?? 0, Date.now(), song)); } else if (!liveStop.current) listenLive(['system'], 4000); });
      }
      return;
    }
    if (lrc.current && media.positionMs != null) setCapLines(lyricLines(lrc.current, media.playing ? media.positionMs : media.positionMs, Date.now(), song));
  }, [media, caption?.kind, caption?.song]); // eslint-disable-line react-hooks/exhaustive-deps
  const startCall = (app: string, since: number) => {
    setCallAsked(since); setCallNote(null); stopCaption();
    setCaption({ kind: 'call', title: `Live transcript · call ${app === 'your browser' ? 'in your browser' : `in ${app}`}`, started: Date.now(), app });
    setView('auto'); setPromptHidden(false);
    listenLive(['system', 'mic'], 5000);
  };
  // The call ended: stop listening and ask whether to keep what was written down.
  useEffect(() => {
    // (A plain browser has no call detection: screenshots keep their demo call.)
    if (caption?.kind !== 'call' || callNow || !isTauri) return;
    const lines = capLines;
    const c = caption;
    stopCaption();
    if (lines.length) setCallDone({ app: c.app ?? 'the call', lines, started: c.started });
  }, [callNow, caption?.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const keepTranscript = async () => {
    const d = callDone;
    if (!d) return;
    setCallDone(null);
    const day = new Date(d.started);
    const name = `Call ${d.app === 'your browser' ? 'in browser' : d.app} ${day.toISOString().slice(0, 10)} ${String(day.getHours()).padStart(2, '0')}.${String(day.getMinutes()).padStart(2, '0')}.txt`;
    const text = transcriptText(d.lines, `Call ${d.app === 'your browser' ? 'in your browser' : `in ${d.app}`}`, d.started);
    try {
      await shelf.add(new File([text], name, { type: 'text/plain' }));
      try { await navigator.clipboard.writeText(text); } catch { /* the window may not have focus */ }
      refreshShelf();
      flash(`Kept “${name}” on the shelf and copied it.`);
    } catch (e) { flash((e as Error).message); }
  };
  // Screenshots and previews in a plain browser.
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__islandSayDemo = (text: string, ms: number, at = Date.now()) => { setSaid(text ? timedLines('demo', text, at, ms) : []); setSayUntil(text ? at + ms + 60_000 : 0); setVoice(text ? 'speaking' : 'idle'); setPromptHidden(false); };
    w.__islandCaptionDemo = (kind: 'lyrics' | 'call', title: string, lines: { text: string; who: Who }[]) => {
      const at = Date.now() - lines.length * 2000;
      setCaption({ kind, title, started: at, app: 'Zoom', song: kind === 'lyrics' ? 'Marconi Union — Weightless' : undefined }); setView('auto'); setPromptHidden(false);
      setCapLines(lines.map((l, i) => ({ key: `d${i}`, text: l.text, who: l.who, at: at + i * 2000 })));
    };
    // 0.26
    w.__islandTranslateDemo = (text: string, to: string, result: string) => { setTr({ text, to, result, busy: false, error: null }); setDismissed(''); };
    w.__islandShelfBusyDemo = (name: string, p: number) => { setWoken(true); setView('shelf'); setShelfSel(name); setShelfBusy(name); setShelfProgress(p); setShelfStatus(`Making a smaller copy of ${name}…`); };
    w.__islandClipsDemo = () => { setWoken(true); setClipStatus(null); setView('clips'); };
    w.__islandCallDoneDemo = (app: string, n: number) => setCallDone({ app, lines: Array.from({ length: n }, (_, i) => ({ key: `x${i}`, text: 'Hello', who: 'you' as const, at: i })), started: Date.now() });
  });

  // ── Window size and visibility ───────────────────────────────────────────
  // When the island changes what it shows while open (slim → peek → menu), the new content eases in too.
  const morphKey = `${mode}-${view}-${mode === 'pill' && !peek ? 'c' : 'x'}-${workView ? 'w' : ''}`;
  const content = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(0);
  const measuredMode = mode === 'home' || mode === 'clip' || mode === 'translate' || mode === 'drop' || mode === 'focus-done' || mode === 'prompter' || mode === 'call-offer' || mode === 'call-done' || (mode === 'pill' && peek);
  useLayoutEffect(() => {
    const el = content.current;
    if (!el || !measuredMode) return;
    const ro = new ResizeObserver(() => setMeasured(Math.ceil(el.scrollHeight)));
    ro.observe(el);
    setMeasured(Math.ceil(el.scrollHeight));
    return () => ro.disconnect();
    // The content exists only once the window is open, so measure again then (0.23.1).
  }, [measuredMode, mode, view, workView, phase === 'closed', morphKey]);

  const top = 0;
  const dims = useMemo(() => {
    if (mode === 'prompter') return { w: 460, h: Math.max(measured, 100) };
    if (mode === 'call-offer' || mode === 'call-done') return { w: 440, h: Math.max(measured, 100) };
    if (mode === 'chat') return { w: 460, h: top + (hasChat ? 500 : 214) };
    if (mode === 'claude') return { w: 480, h: top + 236 };
    if (mode === 'ask') return { w: 440, h: top + 92 + (ask?.options.length ? 40 : 0) + 44 };
    if (mode === 'perm') return { w: 420, h: top + 124 };
    if (mode === 'home' || mode === 'drop') return { w: 440, h: top + Math.max(measured, 120) };
    if (mode === 'clip' || mode === 'focus-done') return { w: 420, h: top + Math.max(measured, 60) };
    if (mode === 'translate') return { w: 440, h: top + Math.max(measured, 120) };
    if (mode === 'pill' && peek) return { w: 380, h: top + Math.max(measured, 56) };
    // Compact: a leading glyph and a short trailing value, Dynamic Island style.
    return COMPACT;
  }, [mode, hasChat, ask?.options.length, peek, measured, top]);

  const shown = mode !== 'hidden';
  const compact = mode === 'pill' && !peek;
  // 0.23.1: opening and closing are animated. Opening: the window shows, the island starts as a small
  // pill, faded, and springs to its size. Closing: the content fades, the island folds back into the
  // top edge, then the window hides.
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  useEffect(() => {
    const ph = phaseRef.current;
    if (shown) {
      if (ph === 'open' || ph === 'opening') return;
      void invokeNative('island_show');
      setPhase('opening');
      let r2 = 0;
      const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setPhase('open')); });
      return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
    }
    if (ph === 'closed') return;
    setPhase('closing');
    const t = setTimeout(() => { setPhase('closed'); void invokeNative('island_hide'); }, reduceMotion() ? 60 : CLOSE_MS);
    return () => clearTimeout(t);
  }, [shown]);
  // Drawn smaller while opening and closing; the window keeps the full size meanwhile.
  const small = phase !== 'open';
  const drawn = small ? COMPACT : dims;
  // 0.25: always floating, with a gap above (never touching the top of the screen).
  // 0.24.1: with real glass on Windows the window is cut to the pill (no shadow to make room for), so
  // it hugs the pill: even if Windows ever blurred the whole window, nothing would show around it.
  const wantGlass = settings.surface === 'glass' && WIN && isTauri;
  const padX = wantGlass ? GLASS_PAD : FLOAT_GAP.side;
  const padTop = MAC ? MAC_TOP : FLOAT_GAP.top;
  const padBottom = wantGlass ? GLASS_PAD : FLOAT_GAP.bottom;
  const winW = dims.w + 2 * padX, winH = dims.h + padTop + padBottom;
  const prev = useRef({ w: 0, h: 0 });
  useEffect(() => {
    if (!shown) return;
    const p = prev.current;
    void invokeNative('island_resize', { width: Math.max(p.w, winW), height: Math.max(p.h, winH) });
    const t = setTimeout(() => void invokeNative('island_resize', { width: winW, height: winH }), OPEN_MS + 60);
    prev.current = { w: winW, h: winH };
    return () => clearTimeout(t);
  }, [winW, winH, shown]);

  // 0.25: real frosted glass on Windows. The app shell blurs the desktop behind the window and cuts the
  // window to the pill's shape; while the pill springs open or folds, the shape follows it frame by frame.
  const shapeSent = useRef('');
  useEffect(() => {
    if (!WIN || !isTauri || phase === 'closed' || phase === 'opening') return;
    if (!wantGlass) {
      if (shapeSent.current) { shapeSent.current = ''; void invokeNative('island_shape', { glass: false, dark: look.dark, x: 0, y: 0, width: 0, height: 0, radius: 0 }).catch(() => undefined); }
      setRealBlur(false);
      return;
    }
    let raf = 0;
    const until = performance.now() + OPEN_MS + 140;
    const send = () => {
      const el = surface.current;
      if (el) {
        const r = el.getBoundingClientRect();
        const rad = parseFloat(getComputedStyle(el).borderTopLeftRadius) || radius;
        const sig = [r.left, r.top, r.width, r.height, rad, look.dark].map((v) => (typeof v === 'number' ? Math.round(v) : v)).join(',');
        if (sig !== shapeSent.current) {
          shapeSent.current = sig;
          void invokeNative<boolean>('island_shape', { glass: true, dark: look.dark, x: r.left, y: r.top, width: r.width, height: r.height, radius: rad })
            .then((ok) => setRealBlur(!!ok)).catch(() => setRealBlur(false));
        }
      }
      if (performance.now() < until) raf = requestAnimationFrame(send);
    };
    send();
    // Animation frames stop in a hidden window: one last shape once the spring has settled.
    const t = setTimeout(send, OPEN_MS + 180);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
  }, [wantGlass, phase, drawn.w, drawn.h, winW, winH, look.dark]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = useCallback(() => {
    setChatOpen(false); setWoken(false); setView('auto'); setClip(null); setTr(null); setDismissed(key);
    if (prompting) setPromptHidden(true);
    // 0.25: × on a pinned island unpins it too (otherwise it couldn't close).
    if (loadIsland().pinned) setSettings(saveIsland({ pinned: false }));
  }, [key, prompting]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && (mode === 'chat' || mode === 'pill' || mode === 'home' || mode === 'clip' || mode === 'prompter' || mode === 'translate')) close(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [mode, close]);

  const enter = () => { clearTimeout(leaveTimer.current); entered.current = true; setHovered(true); };
  const leave = () => { clearTimeout(leaveTimer.current); leaveTimer.current = setTimeout(() => { setHovered(false); if (!woken) setView('auto'); }, 120); };

  const line = voice === 'listening' ? 'Listening…' : voice === 'transcribing' ? 'Got it, writing it down…' : voice === 'speaking' ? 'Speaking…' : head ? head.label : '';
  // Compact trailing value: a number when there is one, else a word (Dynamic Island keeps it to one value).
  // 0.24.3: one short value at most (a number or a time); words became symbols (Apple: compact = glanceable).
  const trailing = voice !== 'idle' ? '' : head ? (head.done ? '' : head.progress != null ? `${Math.round(head.progress * 100)}%` : running.length > 1 ? `${running.length}` : '')
    : focus ? focusLabel(left) : '';
  const kicker = voice !== 'idle' ? 'Voice' : head ? wordOf(head) : new Date(now).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const title = line || (focus ? `Focus · ${focusLabel(left)} left` : 'All quiet');
  const announce = mode === 'clip' ? 'You copied some text. Lotus can explain, summarise, translate, fix or read it.'
    : mode === 'drop' ? 'Drop the file on Keep for later, Ask Lotus, Turn into, or Use in.'
      : mode === 'focus-done' ? 'Focus time is up.'
        : head ? `${wordOf(head)}: ${head.label}${head.done ? ', done' : ''}` : voice !== 'idle' ? line : '';
  // 0.25: always a pill: round ends on the slim and peek states, very round corners on the tall menu.
  const radius = pillRadius(drawn.h);
  const motion = reduceMotion();
  const closing = phase === 'closing';
  // 0.24.3: a real spring to open and morph (Apple keeps elements and morphs between sizes), a soft fold to close.
  const spring = closing ? FOLD : SPRING;
  const dur = motion ? '.01s' : closing ? `${CLOSE_MS / 1000}s` : `${OPEN_MS / 1000}s`;
  const surfaceStyle: React.CSSProperties = {
    ...(look.vars as React.CSSProperties),
    left: padX + (dims.w - drawn.w) / 2, top: padTop, width: drawn.w, height: drawn.h,
    background: 'var(--is-bg)', color: 'var(--is-text)', boxShadow: 'var(--is-shadow)',
    borderRadius: radius,
    opacity: small ? 0 : 1,
    transform: small && !motion ? 'translateY(-6px) scale(.96)' : 'none',
    transformOrigin: 'top center',
    transition: ['width', 'height', 'border-radius', 'left', 'transform'].map((k) => `${k} ${dur} ${spring}`).concat(`opacity ${motion ? '.12s' : closing ? '.22s' : '.16s'} ease`).join(', '),
  };
  // The content shows once the island has room for it, and goes first when it closes.
  // 0.24.3: it eases in (fades up from a slight blur and 97 % size) just after the pill starts to grow,
  // and leaves first when it folds. Reduce Motion: a plain fade.
  const contentStyle: React.CSSProperties = motion
    ? { opacity: small ? 0 : 1, transition: 'opacity .15s ease' }
    : {
      opacity: small ? 0 : 1, filter: small ? 'blur(6px)' : 'blur(0)', transform: small ? 'scale(.97)' : 'none', transformOrigin: 'top center',
      transition: small
        ? `opacity ${CONTENT_OUT_MS}ms ease, filter ${CONTENT_OUT_MS}ms ease, transform ${CONTENT_OUT_MS}ms ease`
        : `opacity ${CONTENT_IN_MS}ms ease ${CONTENT_IN_DELAY_MS}ms, filter ${CONTENT_IN_MS}ms ease ${CONTENT_IN_DELAY_MS}ms, transform ${OPEN_MS}ms ${SPRING} ${CONTENT_IN_DELAY_MS / 2}ms`,
    };


  return (
    <div className="w-screen h-screen flex justify-center items-start select-none overflow-hidden" style={look.vars as React.CSSProperties}>
      {phase !== 'closed' && (
        <div className="relative" style={{ width: winW, height: winH }}>
          <div ref={surface} role="region" aria-label="Lotus island" onPointerEnter={enter} onPointerLeave={leave}
            className="absolute overflow-hidden" style={surfaceStyle}>
            {/* What a screen reader hears: changes of state only, never the ticking timer. */}
            <p className="sr-only" aria-live="polite">{announce}</p>
            <div className="absolute inset-x-0 bottom-0" style={{ top: 0, ...contentStyle }}>
              <div ref={content} key={morphKey} className={motion || small ? '' : 'island-morph-in'}>
                {mode === 'pill' && (compact ? (
                  <div className="h-[34px] flex items-center justify-between" style={{ paddingInline: PILL_INSET }} title={line}>
                    <Mascot hue={hue} mood={mood} size={22} />
                    <span className="flex items-center gap-1.5 text-[13px] font-semibold tabular-nums text-[var(--color-accent-vibrant)]">
                      {voice === 'listening' ? <Mic className="w-4 h-4 animate-pulse" /> : voice !== 'idle' ? <AudioLines className="w-4 h-4" aria-label="Speaking" /> : <>{trailing}{head ? <Ring progress={head.progress ?? null} done={head.done} /> : focus ? <Ring progress={1 - left / focus.total} /> : null}</>}
                    </span>
                  </div>
                ) : (
                  // 0.24.3: one line (Apple: the expanded view shows the essentials, not a paragraph), the glyph
                  // concentric with the round end, the full text in the tooltip and for screen readers.
                  <div style={{ padding: PEEK_INSET }} title={title}>
                    <div className="flex items-center gap-3">
                      {head?.agent && voice === 'idle' ? <AgentFace name={head.agent} size={PEEK_GLYPH} animate={!head.done} mood={head.done ? undefined : 'thinking'} /> : <Mascot hue={hue} mood={mood} size={PEEK_GLYPH} />}
                      <p className="flex-1 min-w-0 truncate text-[15px] font-semibold leading-snug">{brief(title, 30)}</p>
                      <span className="flex items-center gap-1.5 pr-1 text-[13px] font-semibold tabular-nums text-[var(--color-accent-vibrant)]">
                        {trailing}
                        {voice === 'listening' ? <Mic className="w-5 h-5 animate-pulse" /> : voice !== 'idle' ? <AudioLines className="w-5 h-5" aria-label="Speaking" /> : <Ring progress={head?.progress ?? null} done={head?.done} size={22} />}
                      </span>
                    </div>
                    {agentRows.length > 0 && <p className="mt-1 truncate text-[12px] text-[var(--is-muted)]" style={{ paddingLeft: PEEK_GLYPH + 12 }}>{agentRows.length === 1 ? brief(agentRows[0].label, 34) : `and ${agentRows.length} more working`}</p>}
                  </div>
                ))}

                {mode === 'home' && workView && head && (
                  <WorkView pinned={pinned} onPin={togglePin} head={head} others={items.filter((a) => a.id !== head.id && !a.done)} mood={mood} hue={hue}
                    since={firstSeen.current.get(head.id) ?? now} now={now} voice={voice} voiceLine={line}
                    onMenu={() => setView('menu')} onOpen={(page) => void invokeNative('open_main', { view: page })} onHide={close}
                    onStop={head.id.startsWith('run-') ? () => void rpc('agent_stop', { runId: head.id.slice(4) }).catch(() => undefined) : undefined} />
                )}
                {mode === 'home' && !workView && view !== 'shelf' && view !== 'clips' && (
                  <Home pinned={pinned} onPin={togglePin} onLyrics={settings.lyrics !== 'off' && media ? () => startLyrics() : undefined} lyricsOn={caption?.kind === 'lyrics'}
                    onShowWork={busy || prompting ? () => { setView('auto'); setPromptHidden(false); } : undefined} mood={mood} hue={hue} kicker={kicker} title={title} head={head} running={running}
                    media={settings.media ? media : null} onMedia={mediaControl}
                    focus={focus} now={now} onFocus={focusAct}
                    next={next} onJoin={(u) => void openExternal(u)} onFocusTask={(id, t) => setFocus(focusStart(settings.focusMinutes, Date.now(), { id, title: t }))}
                    shelf={shelfItems} onOpenShelf={() => { setShelfStatus(null); setView('shelf'); }}
                    pins={pins} allPins={allPins} onPins={(ids) => setSettings(saveIsland({ pins: ids }))} onAction={(id) => void runAction(id)}
                    onAsk={(t) => withChat((c) => void c.ask(t))} onRemember={remember} onAddTask={addTask}
                    onDictate={() => void runAction('dictate')} onOpen={() => void invokeNative('open_main', {})} onHide={close}
                    onTyping={(b) => { setTyping(b); if (b) void invokeNative('island_focus'); }} notice={notice}
                    snippets={settings.snippets} onSnippet={(sn) => void copySnippet(sn)} onAddSnippet={() => void addSnippetFromClipboard()} onRemoveSnippet={(id) => saveSnippets(removeSnippet(loadIsland().snippets, id))}
                    thoughtTo={settings.thoughtTo} onKeepNote={keepNote}
                    clipCount={settings.clipHistory ? clips.length : null} onOpenClips={() => { setClipStatus(null); setView('clips'); }} />
                )}
                {mode === 'home' && view === 'clips' && (
                  <ClipsView clips={clips} now={now} status={clipStatus} onAct={(a, c) => void clipAct(a, c)} onClear={() => setClips(clearClips)} onBack={() => setView('auto')}
                    onTyping={(b) => { setTyping(b); if (b) void invokeNative('island_focus'); }} />
                )}
                {mode === 'translate' && tr && (
                  <TranslateCard t={tr} copied={trCopied} onLang={(l) => void translateInto(tr.text, l)} onClose={() => { trRun.current++; setTr(null); }}
                    onCopy={() => { if (tr.result) void copyText(tr.result).then((ok) => setTrCopied(ok)); }} />
                )}
                {mode === 'home' && view === 'shelf' && (
                  <ShelfView items={shelfItems} selected={shelfSel} onSelect={setShelfSel} onBack={() => { setView('auto'); setShelfSel(null); }} act={shelfActs} status={shelfStatus} busy={shelfBusy} progress={shelfProgress} canDrag={isTauri} />
                )}
                {mode === 'drop' && <DropZones onDropZone={dropOnZone} />}
                {mode === 'prompter' && (
                  <Prompter kind={caption ? caption.kind : 'say'} title={caption ? caption.title : 'Lotus is speaking'} lines={caption ? capLines : said} now={pnow}
                    mood={mood} hue={hue} pinned={pinned} onPin={togglePin} note={caption ? capNote : null}
                    onMenu={() => { setView('menu'); setWoken(true); }} onHide={close} onStop={caption ? stopCaption : undefined} />
                )}
                {mode === 'call-offer' && callNow && <CallOffer app={callNow.app} hue={hue} note={callNote} onYes={() => startCall(callNow.app, callNow.since)} onNo={() => setCallAsked(callNow.since)} />}
                {mode === 'call-done' && callDone && <CallDone app={callDone.app} lines={callDone.lines.length} hue={hue} onKeep={() => void keepTranscript()} onDelete={() => setCallDone(null)} />}
                {mode === 'clip' && clip && <ClipPeek text={clip} onAction={clipAction} onClose={() => setClip(null)} />}
                {mode === 'focus-done' && <FocusDone task={focus?.task} onMore={() => finishFocus(true)} onDone={() => finishFocus(false)} onClose={() => { setFocusDone(false); setFocus(null); }} />}
              </div>

              {mode === 'ask' && ask && (
                <div className="h-full p-3 flex flex-col" role="alertdialog" aria-label="Lotus is asking you">
                  <div className="flex items-start gap-2.5">
                    <Mascot hue={hue} mood={mood} size={28} />
                    <p className="flex-1 text-[13px] font-medium leading-snug pt-1 line-clamp-2">{ask.question}</p>
                  </div>
                  {ask.options.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5 pl-[38px]">{ask.options.map((o) => <Pill key={o} onClick={() => void answerAsk(ask.runId, ask.askId, o)}>{o}</Pill>)}</div>}
                  <form className="mt-auto pl-[38px] flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { void answerAsk(ask.runId, ask.askId, typed.trim()); setTyped(''); } }}>
                    <input value={typed} onChange={(e) => setTyped(e.target.value)} onFocus={() => void invokeNative('island_focus')} placeholder={voice === 'listening' ? 'Listening… or type' : 'Type an answer'} aria-label="Your answer"
                      className="flex-1 h-8 px-3 rounded-full bg-[var(--is-raised)] text-[13px] text-[var(--is-text)] placeholder:text-[var(--is-muted)] focus:outline-none focus:bg-[var(--is-raised-hover)]" />
                    {voice === 'listening' && <span className="w-8 h-8 inline-flex items-center justify-center text-[var(--petal-red)]" title="Listening"><Mic className="w-4 h-4 animate-pulse" /></span>}
                    <Pill type="submit" primary disabled={!typed.trim()} onClick={() => undefined}>Answer</Pill>
                  </form>
                </div>
              )}

              {mode === 'perm' && perm && (
                <div className="h-full p-3 flex flex-col" role="alertdialog" aria-label="Lotus needs your permission">
                  <div className="flex items-start gap-2.5">
                    <Mascot hue={hue} mood={mood} size={28} />
                    <div className="flex-1 min-w-0 pt-0.5"><p className="text-[12px] text-[var(--is-muted)]">Lotus needs your permission</p><p className="text-[13px] font-medium leading-snug line-clamp-2">{perm.text}</p></div>
                  </div>
                  <div className="mt-auto flex justify-end gap-2">
                    <Pill onClick={() => void decideStep(perm.runId, perm.stepId, false)}><X className="w-3.5 h-3.5" />Deny</Pill>
                    {perm.always && <Pill title={`Stops asking for ${describeAllow(perm.always)}`} onClick={() => void decideStep(perm.runId, perm.stepId, true, true)}>Always Allow</Pill>}
                    <Pill primary onClick={() => void decideStep(perm.runId, perm.stepId, true)}><Check className="w-3.5 h-3.5" />Allow</Pill>
                  </div>
                </div>
              )}

              {mode === 'claude' && claude && (
                <div className="h-full relative">
                  <div className="absolute left-3 top-3"><Mascot hue={hue} mood={mood} size={28} /></div>
                  <ApprovalCard req={claude} more={agents.queue.length - 1} onAnswer={(allow) => void agents.answer(claude, allow)} />
                </div>
              )}

              {chatMounted && (
                <div className={mode === 'chat' ? 'absolute inset-0' : 'hidden'}>
                  <div className="absolute left-3 top-[7px] z-10"><Mascot hue={hue} mood={mood} size={24} /></div>
                  <IslandChat ref={chat} active={mode === 'chat'} onMood={setChatMood} onBusy={(busy, tps) => activity.put({ id: 'island-chat', kind: 'chat', label: busy ? (tps ? `${tps} tok/s` : 'Thinking') : 'Answered', done: !busy })} onClose={close} onHasContent={setHasChat} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
