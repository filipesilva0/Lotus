// Work mode state (session 16): pieces of work, each a conversation with the agent plus the
// artifacts it saved in Lotus Studio/Work/<id>. Lives in App, so a job keeps running (and its
// questions keep arriving) while you use other pages.

import { useCallback, useEffect, useRef, useState } from 'react';
import { agentAvailable, AgentStep, answerAsk, ArtifactInfo, decideStep, HelperInfo, runAgent, stopRun, workArtifacts } from '../lib/agent';
import { historyContent, markInterrupted } from './interrupted';
import { kv } from '../lib/store';
import { expandPluginSlash, pluginSystemBlock } from '../plugins/store';
import { reportActivity } from '../lib/bus';
import { uid } from '../lib/persist';
import type { LotusSettings } from '../types/lotus';
import { speak, voicePrefs } from '../voice/voice';
import { thinkLevelOf, type ThinkLevel } from '../chat/thinkLevel';
import { replyNotes } from '../chat/language';
import { NOTES_CLOSE, NOTES_OPEN } from '../chat/promptCache';
import { effectiveNumCtx } from '../hardware/monitor';

export const WORK_KEY = 'lotus.work.v1';

export interface WorkMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  steps?: AgentStep[];
  error?: string;
  unverified?: string[];
  /** Files attached to a request (names shown on the message). */
  files?: { name: string; kind: 'image' | 'text' }[];
  /** Text of attached text/code files, sent to the model with this message (kept for later turns). */
  attached?: string;
  /** 0.38: what the person sees as their message when a form (Video page) wrote longer instructions for the model. */
  shown?: string;
  /** 0.48: the project folder this reply worked in, when Work switched to coding mode (shown as a "Coding" label). */
  coding?: string;
  /** 0.51: this reply worked on the work's book (Novel mode). */
  novel?: boolean;
  /** 0.11.0: the model's reasoning before and between steps, how long it took, and its speed. */
  thinking?: string;
  thinkingMs?: number;
  tokensPerSec?: number;
  /** 0.11.0: helper agents deployed during this reply, in the order they started. */
  agents?: HelperInfo[];
  /** 0.15.1: the core's run for this reply; `pending` until that run has ended, then when it `ended`. */
  runId?: string;
  pending?: boolean;
  ended?: number;
  /** 0.15.1: you pressed Stop. */
  stopped?: boolean;
  /** 0.15.1: Lotus closed (app or core) before this reply finished; set on startup (interrupted.ts). */
  interrupted?: boolean;
  ts: number;
}

/** A file attached in the Work chat bar, already read: images as base64, text as UTF-8. */
export interface WorkAttachment { name: string; kind: 'image' | 'text'; data: string }

/** Attached text files, as the model sees them after the request (capped so one file can't fill the context). */
export function attachedText(files: WorkAttachment[], cap = 60_000): string {
  let left = cap;
  return files.filter((f) => f.kind === 'text').map((f) => {
    const body = f.data.length > left ? `${f.data.slice(0, Math.max(0, left))}\n[…cut: the file is longer]` : f.data;
    left = Math.max(0, left - f.data.length);
    return `Attached file "${f.name}":\n\`\`\`\n${body}\n\`\`\``;
  }).join('\n\n');
}
export interface WorkItem { id: string; title: string; ts: number; pinned?: boolean; messages: WorkMsg[]; /** A folder the agent may read and edit for this work (0.9.1). */ folder?: string; /** 0.11.0: the model thinks before it acts (shown above the reply). Before 0.24 on/off; read it with `thinkLevelOf`. */ think?: boolean; /** 0.24: thinking level. */ thinkLevel?: ThinkLevel }
export interface PendingAsk { workId: string; runId: string; askId: string; question: string; options: string[] }

const blank = (): WorkItem => ({ id: uid('work'), title: 'New work', ts: Date.now(), messages: [] });
const load = (): WorkItem[] => { const l = kv.getJson<WorkItem[]>(WORK_KEY, []); return Array.isArray(l) ? l : []; };

/** Saved Work at startup: nothing is running yet, so a reply that was still going was cut off. */
function loadAtStart(): { items: WorkItem[]; cutOff: string[] } {
  const r = markInterrupted(load());
  return { items: r.items, cutOff: r.runIds };
}

/** The plan the agent wrote (latest plan.set) and which steps it ticked since. */
export function planOf(item: WorkItem | undefined): { steps: string[]; done: Set<number> } | null {
  if (!item) return null;
  for (let i = item.messages.length - 1; i >= 0; i--) {
    const st = item.messages[i].steps ?? [];
    const k = [...st].reverse().findIndex((s) => s.tool === 'plan.set' && s.status === 'done');
    if (k < 0) continue;
    const at = st.length - 1 - k;
    const steps = (st[at].data?.plan as string[]) ?? [];
    const done = new Set<number>();
    item.messages.slice(i).forEach((m, mi) => (m.steps ?? []).forEach((s, si) => {
      if (mi === 0 && si <= at) return;
      if (s.tool === 'plan.check' && s.status === 'done' && typeof s.data?.checked === 'number') done.add(s.data.checked as number);
    }));
    return { steps, done };
  }
  return null;
}

/** Merges a helper's latest state into a reply's agent list (new ones at the end). */
export function upsertHelper(list: HelperInfo[] = [], h: HelperInfo): HelperInfo[] {
  const i = list.findIndex((x) => x.id === h.id);
  return i < 0 ? [...list, h] : list.map((x, k) => (k === i ? { ...x, ...h } : x));
}

/** Agents of a reply that are still busy, and how many of them are done (for "2 of 3 agents done"). */
export function agentProgress(list: HelperInfo[] = []): { total: number; done: number; running: number } {
  return { total: list.length, done: list.filter((h) => h.status === 'done' || h.status === 'error' || h.status === 'stopped').length, running: list.filter((h) => h.status === 'running').length };
}

/** Helpers (agent.delegate) that worked on an item, with their steps. */
export function helpersOf(steps: AgentStep[] = []): { name: string; goal: string; steps: AgentStep[] }[] {
  const by = new Map<string, { name: string; goal: string; steps: AgentStep[] }>();
  for (const s of steps) {
    const name = s.data?.helper as string | undefined;
    if (!name) continue;
    if (!by.has(name)) by.set(name, { name, goal: String(s.data?.goal ?? ''), steps: [] });
    by.get(name)!.steps.push(s);
  }
  return [...by.values()];
}

export function useWork(settings: LotusSettings) {
  const [start] = useState(loadAtStart);
  const [items, setItems] = useState<WorkItem[]>(() => (start.items.length ? start.items : [blank()]));
  const [activeId, setActiveId] = useState(() => items[0].id);
  const [running, setRunning] = useState<Record<string, { runId: string; ctrl: AbortController }>>({});
  const [asks, setAsks] = useState<PendingAsk[]>([]);
  const [artifacts, setArtifacts] = useState<Record<string, ArtifactInfo[]>>({});
  const ref = useRef(items); ref.current = items;
  const settingsRef = useRef(settings); settingsRef.current = settings;

  useEffect(() => { kv.setJson(WORK_KEY, items.filter((i) => i.messages.length)); }, [items]);

  // A window reload leaves the core running: stop the runs of replies closed at startup, so no
  // job keeps going (and writing files) where nobody can see it. Best effort; the core may be
  // starting, or already gone and restarted (it closes its own stale runs then).
  useEffect(() => {
    if (!start.cutOff.length) return;
    let tries = 0;
    const t = window.setInterval(() => {
      if (!agentAvailable() && ++tries < 30) return;
      window.clearInterval(t);
      if (agentAvailable()) start.cutOff.forEach((id) => void stopRun(id).catch(() => undefined));
    }, 1000);
    return () => window.clearInterval(t);
  }, [start]);

  const refreshArtifacts = useCallback(async (id: string) => {
    if (!agentAvailable()) return;
    try { const list = await workArtifacts(id); setArtifacts((a) => ({ ...a, [id]: list })); } catch { /* core busy */ }
  }, []);
  // At startup the core may still be starting: keep trying for a while, so the Artifacts panel of the
  // open work doesn't stay empty until the next file is saved.
  useEffect(() => {
    if (agentAvailable()) { void refreshArtifacts(activeId); return; }
    let tries = 0;
    const t = window.setInterval(() => {
      if (!agentAvailable() && ++tries < 30) return;
      window.clearInterval(t);
      void refreshArtifacts(activeId);
    }, 1000);
    return () => window.clearInterval(t);
  }, [activeId, refreshArtifacts]);

  const patch = useCallback((id: string, fn: (w: WorkItem) => WorkItem) => setItems((l) => l.map((w) => (w.id === id ? fn(w) : w))), []);
  const patchMsg = useCallback((id: string, mid: string, fn: (m: WorkMsg) => WorkMsg) => patch(id, (w) => ({ ...w, messages: w.messages.map((m) => (m.id === mid ? fn(m) : m)) })), [patch]);

  const newWork = useCallback(() => {
    const empty = ref.current.find((w) => !w.messages.length);
    if (empty) { setActiveId(empty.id); return empty.id; }
    const w = blank();
    // Known at once, so a page that starts a job right after (Video, 0.21) can send to it before the next render.
    ref.current = [w, ...ref.current];
    setItems((l) => [w, ...l]);
    setActiveId(w.id);
    return w.id;
  }, []);

  const remove = useCallback((id: string) => {
    running[id]?.ctrl.abort();
    const rest = ref.current.filter((w) => w.id !== id);
    const next = rest.length ? rest : [blank()];
    setItems(next);
    if (activeId === id) setActiveId(next[0].id);
  }, [activeId, running]);

  /**
   * Sends a request. `from` (0.11.0, Edit and Try Again): the id of an earlier request to replace;
   * it and everything after it are dropped first, and its attached files are kept.
   */
  const send = useCallback(async (text: string, workId = activeId, files: WorkAttachment[] = [], from?: string, shown?: string): Promise<string> => {
    // 0.21: plugin slash commands (/logo …) work here too, and plugin skills that fit the request are added.
    const t = expandPluginSlash(text.trim()) || (files.length ? 'Look at the attached files.' : '');
    const item0 = ref.current.find((w) => w.id === workId);
    if (!t || !item0 || running[workId]) return '';
    if (!agentAvailable()) throw new Error('Work mode needs the Lotus core, which runs with the desktop app.');
    const cut = from ? item0.messages.findIndex((m) => m.id === from) : -1;
    const old = cut >= 0 ? item0.messages[cut] : undefined;
    const item: WorkItem = cut >= 0 ? { ...item0, messages: item0.messages.slice(0, cut) } : item0;
    const s = settingsRef.current;
    const attached = attachedText(files) || old?.attached || '';
    const images = files.filter((f) => f.kind === 'image').map((f) => f.data);
    const keptFiles = files.length ? files.map((f) => ({ name: f.name, kind: f.kind })) : old?.files;
    const user: WorkMsg = { id: uid('wm'), role: 'user', content: t, ts: Date.now(),
      ...(keptFiles?.length ? { files: keptFiles } : {}), ...(attached ? { attached } : {}), ...(shown?.trim() ? { shown: shown.trim() } : {}) };
    const reply: WorkMsg = { id: uid('wm'), role: 'assistant', content: '', steps: [], pending: true, ts: Date.now() };
    patch(workId, (w) => ({ ...w, ts: Date.now(), title: w.messages.length && cut !== 0 ? w.title : (user.shown ?? t).split('\n')[0].slice(0, 48), messages: [...(cut >= 0 ? w.messages.slice(0, cut) : w.messages), user, reply] }));
    let thinkStart = 0;
    // A stopped or cut-off reply says what it had done, so "keep going" has something to continue.
    const history = [...item.messages, user].map((m) => ({ m, text: historyContent(m) })).filter((x) => x.text.trim()).slice(-16)
      .map(({ m, text }) => ({ role: m.role, content: m.attached ? `${text}\n\n${m.attached}` : text, ...(m === user && images.length ? { images } : {}) }));
    // 0.38: European vs Brazilian Portuguese, and "just the number", ride with the newest message.
    const said = replyNotes(t, typeof navigator !== 'undefined' ? navigator.language : '');
    if (said.length && history.length) {
      const k = history.length - 1;
      history[k] = { ...history[k], content: `${NOTES_OPEN}\n${said.join('\n\n')}${NOTES_CLOSE}${history[k].content}` };
    }
    const ctrl = new AbortController();
    const activity = `work-${workId}`;
    // 0.39 (critique #14): the island said "Working" for a whole 3-minute film. It now says what is
    // happening and how far along ("Filming clip 1 of 3 · step 12 of 30 · about 2 min left").
    let lastLabel = '';
    const say = (label: string) => { if (label !== lastLabel) { lastLabel = label; reportActivity({ id: activity, kind: 'build', label }); } };
    say('Starting');
    let runId = '';
    try {
      setRunning((r) => ({ ...r, [workId]: { runId: '', ctrl } }));
      const done = await runAgent({
        model: s.selectedModel, prompt: t, workId, memoryOn: s.autoMemory !== false, web: true, folders: [...(item.folder ? [item.folder] : []), ...(s.agentFolders ?? [])],
        options: { temperature: s.temperature, topP: s.topP, topK: s.topK, numCtx: effectiveNumCtx() },
        // 0.21: Think works as in Chat: the model reasons in its own turns (shown in the Thinking pill), and
        // the tool turns stay plain. Before, `options.think` made every turn reason, and on engines that
        // don't send reasoning apart that reasoning came out as the answer's text.
        think: thinkLevelOf(item),
        messages: [{ role: 'system', content: (s.systemPrompt ?? '') + pluginSystemBlock(t) }, ...history],
      }, (e) => {
        const rid = (e as unknown as { runId?: string }).runId;
        if (rid && !runId) {
          runId = rid;
          setRunning((r) => (r[workId] ? { ...r, [workId]: { ...r[workId], runId } } : r));
          patchMsg(workId, reply.id, (m) => ({ ...m, runId: rid }));
        }
        if (e.kind === 'token') {
          say('Writing the answer');
          patchMsg(workId, reply.id, (m) => ({ ...m, content: m.content + e.text, ...(thinkStart && m.thinkingMs === undefined ? { thinkingMs: Date.now() - thinkStart } : {}) }));
        } else if (e.kind === 'thinking') {
          say('Thinking');
          if (!thinkStart) thinkStart = Date.now();
          // Thinking again after a step (a later turn): keep the first duration, add the text.
          patchMsg(workId, reply.id, (m) => ({ ...m, thinking: (m.thinking ?? '') + e.text }));
        } else if (e.kind === 'stats') patchMsg(workId, reply.id, (m) => ({ ...m, tokensPerSec: Math.round(e.tokensPerSec) || m.tokensPerSec }));
        else if (e.kind === 'helper') {
          patchMsg(workId, reply.id, (m) => ({ ...m, agents: upsertHelper(m.agents, e.helper) }));
          // Each agent is its own line on the island too (it also reads the core's events directly).
          const h = e.helper, end = h.status !== 'queued' && h.status !== 'running';
          if (end) void refreshArtifacts(workId); // a helper saves its files in the same work folder
          reportActivity({ id: `agent-${h.id}`, kind: 'build', agent: h.name, label: `${h.name} · ${end ? (h.status === 'done' ? 'Done' : h.status === 'error' ? 'Failed' : 'Stopped') : h.status === 'queued' ? 'Waiting its turn' : `${h.current ?? 'Working'}${h.steps ? ` · ${h.steps} step${h.steps === 1 ? '' : 's'}` : ''}`}`, done: end });
        }
        else if (e.kind === 'coding') patchMsg(workId, reply.id, (m) => ({ ...m, coding: e.folder }));
        else if (e.kind === 'novel') patchMsg(workId, reply.id, (m) => ({ ...m, novel: true }));
        else if (e.kind === 'reset') patchMsg(workId, reply.id, (m) => ({ ...m, content: m.content.slice(0, e.keep) }));
        else if (e.kind === 'step') {
          // Thinking ends when the model starts acting (a step) or writing (a token).
          if (thinkStart) patchMsg(workId, reply.id, (m) => (m.thinkingMs === undefined ? { ...m, thinkingMs: Date.now() - thinkStart } : m));
          patchMsg(workId, reply.id, (m) => {
            const list = m.steps ?? [];
            const i = list.findIndex((x) => x.id === e.step.id);
            return { ...m, steps: i < 0 ? [...list, e.step] : list.map((x, k) => (k === i ? e.step : x)) };
          });
          if (e.step.status === 'done' && e.step.tool === 'artifact.write') void refreshArtifacts(workId);
          say(e.step.status === 'waiting' ? 'Needs you' : workActivityLabel(e.step));
        } else if (e.kind === 'ask') {
          setAsks((a) => [...a, { workId, runId: rid ?? runId, askId: e.askId, question: e.question, options: e.options }]);
          say('Asking you');
        } else if (e.kind === 'answered') setAsks((a) => a.filter((x) => x.askId !== e.askId || x.runId !== (rid ?? runId)));
      }, ctrl.signal);
      patchMsg(workId, reply.id, (m) => ({ ...m, content: done.content || m.content, unverified: done.unverified.length ? done.unverified : undefined,
        ...(thinkStart && m.thinkingMs === undefined ? { thinkingMs: Date.now() - thinkStart } : {}) }));
      // 0.20.0: a run that never answered says so instead of "Work done".
      // 0.50: a coding run whose checks still fail says so instead of "Work done".
      const checksFail = done.checks && !done.checks.ok;
      reportActivity({ id: activity, kind: 'build', label: checksFail ? 'Checks failing' : done.unfinished ? "Didn't finish" : 'Work done', done: true });
      void refreshArtifacts(workId);
      if (voicePrefs().notify && done.content) void speak(checksFail ? "Lotus finished, but its checks still fail." : done.unfinished ? "Lotus couldn't finish the work." : `Done. ${done.content.split(/(?<=[.!?])\s/)[0]}`);
      return done.content;
    } catch (e) {
      const msg = (e as Error).message;
      patchMsg(workId, reply.id, (m) => ({ ...m, error: ctrl.signal.aborted ? undefined : msg }));
      reportActivity({ id: activity, kind: 'build', label: ctrl.signal.aborted ? 'Stopped' : 'Failed', done: true });
      if (!ctrl.signal.aborted) throw e;
      return '';
    } finally {
      const stopped = ctrl.signal.aborted;
      patchMsg(workId, reply.id, ({ pending: _p, ...m }) => ({ ...m, ended: Date.now(), ...(stopped ? { stopped } : {}) }));
      setRunning((r) => { const { [workId]: _gone, ...rest } = r; return rest; });
      setAsks((a) => a.filter((x) => x.workId !== workId));
    }
  }, [activeId, running, patch, patchMsg, refreshArtifacts]);

  const stop = useCallback((workId = activeId) => running[workId]?.ctrl.abort(), [activeId, running]);
  const answer = useCallback(async (a: PendingAsk, text: string) => {
    setAsks((l) => l.filter((x) => x !== a));
    await answerAsk(a.runId, a.askId, text);
  }, []);
  const decide = useCallback((step: AgentStep, allow: boolean, always = false, change = '') => decideStep(step.runId, step.id, allow, always, change), []);
  /** Edit a request: send the new text in its place (what came after it is replaced). */
  const edit = useCallback((msgId: string, text: string, workId = activeId) => send(text, workId, [], msgId), [activeId, send]);
  /** Try again: send the request before this reply once more. */
  const retry = useCallback((replyId: string, workId = activeId) => {
    const w = ref.current.find((x) => x.id === workId);
    const i = w ? w.messages.findIndex((m) => m.id === replyId) : -1;
    const req = i > 0 ? w!.messages[i - 1] : undefined;
    return req && req.role === 'user' ? send(req.content, workId, [], req.id) : Promise.resolve('');
  }, [activeId, send]);

  const active = items.find((w) => w.id === activeId) ?? items[0];
  return { items, active, activeId: active.id, setActiveId, newWork, remove, patch, send, stop, answer, decide, edit, retry,
    busy: !!running[active.id], runningIds: Object.keys(running), asks: asks.filter((a) => a.workId === active.id), allAsks: asks,
    artifacts: artifacts[active.id] ?? [], refreshArtifacts };
}

export type Work = ReturnType<typeof useWork>;

/** What the island says for a Work step: the step, plus how far along it is while it runs. */
export function workActivityLabel(step: Pick<AgentStep, 'label' | 'detail' | 'status'>): string {
  const d = step.detail?.trim();
  if (step.status !== 'running' || !d) return step.label;
  // Progress that already names the step ("Filming clip 1 of 3 · …") stands alone.
  return d.toLowerCase().startsWith(step.label.toLowerCase().split(' ')[0]) ? d : `${step.label} · ${d}`;
}
