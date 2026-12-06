import { privacyOn } from '../lib/privacy';
import { useCallback, useEffect, useRef, useState } from 'react';
import { documentText, READABLE } from '../lib/docText';
import { ChatFolder, ChatMessage, ChatSession, ChatSource, ChatToolCall, ContextItem, LotusSettings, MemoryItem } from '../types/lotus';
import { ChatTurn, fileToBase64 } from '../services/ollamaService';
import { llm } from '../services/llm';
import { searchRepo } from '../research/repos';
import { RepoId } from '../research/types';
import { STUDY_LABEL, weightOf } from '../research/evidence';
import { reportActivity } from '../lib/bus';
import { uid, usePersisted } from '../lib/persist';
import { addBranch, switchBranch } from '../chat/branching';
import { appendAfterRewind, branchFrom, rewindIndex } from '../chat/rewind';
import { findPersonality, personalityBlock } from '../chat/personalities';
import { replyStyleBlock, replyStyleOf } from '../chat/replyStyle';
import { contextItemFromText, contextPayload, detectMemory, estimateTokens, newSession, TEXT_EXT } from '../chat/helpers';
import { readPage, searchWebFull, webContextBlock, WebResult } from '../chat/webSearch';
import { sourceQuality } from '../chat/webCore';
import { planSearch } from '../chat/searchPlan';
import { STAGES, thinkingStream } from '../chat/thinking';
import { thinkLevelOf, type ThinkLevel } from '../chat/thinkLevel';
import { rethinkRequest, rethinkRounds } from '../chat/rethink';
import { effectiveNumCtx, hardware, modelCapabilities } from '../hardware/monitor';
import { agentPool } from '../agents/pool';
import { loadMemory, memoryStore, useMemoryStore } from '../memory/store';
import { buildRecall, stableRecall } from '../memory/recall';
import { LANGUAGE_RULE, replyNotes } from '../chat/language';
import { maybeTidy } from '../memory/tidy';
import { feedbackEffect, feedbackNote, type Feedback } from '../chat/feedback';
import { considerSkill, correction, isComplexExchange, positiveFeedback, recordUse, recordWin, reflect, refineSkill, saveAsSkill, shouldReflect } from '../memory/learn';
import type { ContextFile } from '../context/discover';
import { CHOICES_INSTRUCTIONS } from '../chat/choices';
import { installInstructions, type InstallTarget } from '../chat/install';
import { wantsImage, wantsInstall } from '../chat/promptParts';
import { imageInstructions } from '../chat/imageProposal';
import { imageChoices } from '../chat/imageChoices';
import { videoInstructions, wantsVideo } from '../chat/videoProposal';
import { videoChoices } from '../chat/videoChoices';
import { installTarget } from '../setup/jobs';
import { shouldRename, suggestTitle, withFinishedReply } from '../chat/rename';
import { pluginSystemBlock } from '../plugins/store';
import { historyTurns, stableSystem, withNotes } from '../chat/promptCache';
import { noteChatSuccess } from '../lib/pro';
import { kv, storeMode } from '../lib/store';
import { agentAvailable, decideStep, runAgent, warmAgent, type AgentStep } from '../lib/agent';
import { blindOrder, blindPick, combineRequest, finished, keepAnswer, laneHistory, settleCompare, stopCompare, type CompareAnswer, type CompareTarget } from '../chat/compare';
import { addScore } from '../chat/blindScores';
import { runAnswers, streamTarget } from '../chat/compareRun';

const SESSIONS_KEY = 'lotus.sessions.v1';
const ACTIVE_KEY = 'lotus.activeSession.v1';
const BACKFILL_KEY = 'lotus.memory.backfilled.v1';
const now = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const clean = (list: ChatSession[]): ChatSession[] =>
  list.filter((s) => !s.incognito).map((s) => ({ ...s, messages: strip(s.messages) }));
function strip(ms: ChatMessage[]): ChatMessage[] {
  return ms.map((m) => {
    const { images: _i, ...rest } = m;
    return {
      ...rest, isStreaming: false,
      attachment: m.attachment?.url.startsWith('blob:') ? undefined : m.attachment,
      files: m.files?.map((f) => ({ ...f, url: undefined })),
      branch: m.branch ? { ...m.branch, list: m.branch.list.map(strip) } : undefined,
    };
  });
}

function load(): ChatSession[] {
  try {
    const raw = JSON.parse(kv.getItem(SESSIONS_KEY) || '[]') as ChatSession[];
    const t = Date.now();
    // 0.29: a comparison that was running when Lotus closed shows as stopped.
    return raw.map((s, i) => ({ ...s, ts: s.ts ?? t - i * 60_000, messages: (s.messages ?? []).map((m) => (m.compare ? stopCompare(m) : m)) }));
  } catch { return []; }
}

/** Memory is on unless the chat is incognito or the user switched it off with the header toggle. */
export const memoryOnFor = (s: Pick<ChatSession, 'incognito' | 'memoryOff'>) => !s.incognito && !s.memoryOff;

const indexable = (s: ChatSession, ms: ChatMessage[]) =>
  ms.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim() && !m.isStreaming)
    .map((m) => ({ id: m.id, sessionId: s.id, title: s.title, role: m.role, content: m.content, ts: s.ts }));

export interface SendOptions { files?: File[]; modelOverride?: string; forceFiles?: string[] }
export interface RawExchange { request: unknown; response: unknown; at: number }

interface GenOpts { model: string; search?: boolean; web?: boolean; /** 0.24: thinking level; 'off' or unset = none. */ think?: ThinkLevel; force?: string[]; query?: string }

export function useChat(settings: LotusSettings) {
  const initial = useRef<ChatSession[]>(null as unknown as ChatSession[]);
  if (!initial.current) { const l = load(); initial.current = l.length ? l : [newSession('')]; }
  const ref = useRef<ChatSession[]>(initial.current);
  const [sessions, setSessionsState] = useState<ChatSession[]>(initial.current);
  const [activeId, setActiveId] = useState<string>(() => { try { return JSON.parse(kv.getItem(ACTIVE_KEY) || '""'); } catch { return ''; } });
  const [folders, setFolders] = usePersisted<ChatFolder[]>('lotus.folders.v1', []);
  const { memories: memory } = useMemoryStore();
  const [isStreaming, setIsStreaming] = useState(false);
  const [raw, setRaw] = useState<RawExchange | null>(null);
  const abort = useRef<AbortController | null>(null);
  const run = useRef<Promise<void> | null>(null);
  const setRef = useRef(settings); setRef.current = settings;
  /** Context files of the active chat's workspace folder (set by ChatWorkspace). */
  const projectRef = useRef<{ sid: string; files: ContextFile[] }>({ sid: '', files: [] });

  const mutate = useCallback((fn: (p: ChatSession[]) => ChatSession[]) => { ref.current = fn(ref.current); setSessionsState(ref.current); }, []);
  const patchSession = useCallback((id: string, fn: (s: ChatSession) => ChatSession) => mutate((p) => p.map((s) => (s.id === id ? fn(s) : s))), [mutate]);
  const patchMsg = useCallback((sid: string, mid: string, patch: Partial<ChatMessage> | ((m: ChatMessage) => Partial<ChatMessage>)) =>
    patchSession(sid, (s) => ({ ...s, messages: s.messages.map((m) => (m.id === mid ? { ...m, ...(typeof patch === 'function' ? patch(m) : patch) } : m)) })), [patchSession]);

  const active = sessions.find((s) => s.id === activeId) ?? sessions[0];

  useEffect(() => { if (!isStreaming) { try { kv.setItem(SESSIONS_KEY, JSON.stringify(clean(sessions).slice(0, storeMode() === 'core' ? 200 : 80))); } catch { /* quota */ } } }, [sessions, isStreaming]);
  useEffect(() => { if (active) kv.setItem(ACTIVE_KEY, JSON.stringify(active.id)); }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Long-term memory: load it, and index chats saved before memory search existed (once).
  useEffect(() => {
    void loadMemory().then(() => {
      if (kv.getItem(BACKFILL_KEY)) return;
      const msgs = ref.current.filter(memoryOnFor).flatMap((s) => indexable(s, s.messages));
      void memoryStore.index(msgs).then(() => kv.setItem(BACKFILL_KEY, '1'));
    });
  }, []);

  /** After a reply: index it for recall and start learning jobs (memory on only). */
  const afterReply = useCallback((sid: string, aiId: string, o: GenOpts, usedSkillIds: string[]) => {
    const s = ref.current.find((x) => x.id === sid);
    if (!s || !memoryOnFor(s)) return;
    const st = setRef.current;
    const i = s.messages.findIndex((m) => m.id === aiId);
    const ai = s.messages[i];
    if (!ai?.content || ai.interrupted) return;
    void memoryStore.index(indexable(s, s.messages.slice(Math.max(0, i - 1), i + 1)));
    const turns = s.messages.slice(0, i + 1).map((m) => ({ role: m.role, content: m.content }));
    const userTurns = turns.filter((t) => t.role === 'user').length;
    const lastUser = s.messages[i - 1]?.content ?? '';
    if (usedSkillIds.length) void recordUse(memoryStore.get().skills.filter((k) => usedSkillIds.includes(k.id)));
    if (st.autoMemory && shouldReflect(userTurns, lastUser)) void reflect(turns, undefined, sid, ref.current.find((x) => x.id === sid)?.folderId).catch(() => undefined);
    // Once a day: merge duplicates, let stale short-term notes fade, move what keeps coming up to long-term.
    maybeTidy(ref.current.map((x) => x.id));
    if (st.autoSkills && !usedSkillIds.length && isComplexExchange(turns, { thinking: !!o.think && o.think !== 'off' })) void considerSkill(turns).catch(() => undefined);
  }, []);

  /** After the first reply: let the background tasks model name the chat (only if Lotus chose the title). */
  const autoRename = useCallback((sid: string, aiId?: string, reply?: string) => {
    const now = ref.current.find((x) => x.id === sid);
    // 0.20.0: React may not have applied the end of the stream yet, so the reply that just finished
    // still looked "streaming" and the chat kept its first message as its name. Use what we know.
    const s = now && aiId ? withFinishedReply(now, aiId, reply ?? '') : now;
    if (!s || !setRef.current.autoRename || !shouldRename(s)) return;
    const was = s.title;
    void suggestTitle(s).then((title) => {
      if (!title) return;
      // The user may have renamed it meanwhile: only replace the title Lotus set.
      patchSession(sid, (x) => (x.title === was && x.autoTitle === was ? { ...x, title, autoTitle: title } : x));
    }).catch(() => undefined);
  }, [patchSession]);

  // ── Generation ───────────────────────────────────────────────────────────
  const generate = useCallback(async (sid: string, aiId: string, o: GenOpts) => {
    const s = setRef.current;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setIsStreaming(true);
    agentPool.setForegroundBusy(true);
    let acc = '', thinking = '', tStart = 0, tEnd = 0;
    let lastReport = 0;
    let usedSkillIds: string[] = [];
    const session0 = ref.current.find((x) => x.id === sid)!;
    const idx = session0.messages.findIndex((m) => m.id === aiId);
    const history = session0.messages.slice(0, idx);
    const memOn = memoryOnFor(session0);
    const numCtx = effectiveNumCtx();
    const plan = hardware.get().plan;
    const budget = Math.max(4000, plan.contextBudgetTokens * 4);
    const tools: ChatToolCall[] = [];
    const tool = (label: string, detail?: string) => { const t: ChatToolCall = { id: uid('t'), label, status: 'running', detail }; tools.push(t); patchMsg(sid, aiId, { tools: [...tools] }); return t.id; };
    const toolDone = (id: string, status: 'done' | 'error', detail?: string, empty?: boolean) => { const k = tools.findIndex((t) => t.id === id); if (k >= 0) { tools[k] = { ...tools[k], status, detail: detail ?? tools[k].detail, ...(empty ? { empty: true } : {}) }; patchMsg(sid, aiId, { tools: [...tools] }); } };

    try {
      if (!o.model) throw new Error('No model selected. Open Models to download one.');
      const sources: ChatSource[] = [];
      let sourceText = '';
      // 0.33: set when the web gave fewer than 3 results or one site only (or nothing): the model says so.
      let thinNote = '';

      // 1a. Optional academic source search (keywords go to the repositories).
      if (o.search && o.query) {
        // 0.37: Semantic Scholar and Europe PMC bring citation counts and study types; the strongest papers go first.
        const repos: RepoId[] = ['semanticscholar', 'europepmc', 'openalex', 'arxiv'];
        const ids = repos.map((r) => tool(`Searching ${r}`, o.query));
        const results = await Promise.all(repos.map(async (r, i) => {
          const res = await searchRepo(r, o.query!, { limit: 3, signal: ctrl.signal });
          toolDone(ids[i], res.error ? 'error' : 'done', res.error ?? `${res.sources.length} found · ${o.query}`);
          return res.sources;
        }));
        const seen = new Set<string>();
        results.flat().filter((src) => src.abstract.length > 60).sort((a, b) => weightOf(b) - weightOf(a)).forEach((src) => {
          const key = src.doi?.toLowerCase() || src.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          if (seen.has(key) || sources.length >= 6) return;
          seen.add(key);
          sources.push({ n: sources.length + 1, title: src.title, url: src.url, repo: src.repo, year: src.year });
          const facts = [src.year, src.studyType && src.studyType !== 'other' ? STUDY_LABEL[src.studyType].toLowerCase() : '', src.sampleSize ? `n=${src.sampleSize}` : '', src.citations ? `cited ${src.citations}x` : ''].filter(Boolean).join(', ');
          sourceText += `[${sources.length}] ${src.title}${facts ? ` (${facts})` : ''}: ${(src.abstract ?? '').slice(0, 500)}\n`;
        });
      }

      // 1b. Optional web search. First the chat model decides from the recent conversation whether this
      //     message needs the web and writes a query that stands on its own (chat/searchPlan.ts), so a
      //     follow-up like "and the yellow one?" is searched with its topic, and "thanks!" isn't searched.
      //     Then search, and open and read the top pages.
      if (o.web && o.query) {
        const pid = tool('Web search', 'Checking whether this needs a search');
        // A model that can't answer within 20 s (still loading, busy) leaves it to the rule.
        const planSignal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(20_000)]);
        const earlier = history[history.length - 1]?.role === 'user' ? history.slice(0, -1) : history;
        const plan = await planSearch(
          earlier.map((m) => ({ role: m.role, content: m.content })), o.query,
          async (turns) => (await llm.chatOnce(turns, { model: o.model, numCtx: Math.min(numCtx || 4096, 4096), temperature: 0, numPredict: 48, signal: planSignal, think: false })).content,
        );
        if (ctrl.signal.aborted) throw new DOMException('Stopped', 'AbortError');
        toolDone(pid, 'done', plan.search ? `Search for: ${plan.query}` : 'Not needed for this message');
        let results: WebResult[] = [];
        if (plan.search) {
          const sid1 = tool('Searching the web', plan.query);
          try {
            const found = await searchWebFull(plan.query, { provider: s.webSearchProvider, searxngUrl: s.searxngUrl, limit: 6, signal: ctrl.signal });
            results = found.results.slice(0, 6);
            const q = sourceQuality(results);
            if (q.thin) thinNote = q.note;
            toolDone(sid1, 'done', results.length ? `${results.length} result${results.length === 1 ? '' : 's'}${q.thin ? ' · few sources' : ''} · ${found.provider}` : `No results for “${plan.query}” · ${found.provider}`, !results.length);
            if (!results.length) thinNote = '(Lotus) The web search found nothing for this. Say so, and answer only from what you know, saying it may be out of date.';
          } catch (e) {
            if (ctrl.signal.aborted) throw e;
            toolDone(sid1, 'error', (e as Error).message);
          }
        }
        if (results.length) {
          const toRead = results.slice(0, Math.max(0, Math.min(5, s.webPagesToRead)));
          const pages = await Promise.all(toRead.map(async (r) => {
            const id = tool('Reading', r.url.replace(/^https?:\/\//, '').slice(0, 60));
            const p = await readPage(r.url, ctrl.signal);
            toolDone(id, p.error ? 'error' : 'done', p.error ?? `${p.title || r.title} · ${p.text.length.toLocaleString()} characters`);
            return p;
          }));
          const first = sources.length;
          results.forEach((r) => sources.push({ n: sources.length + 1, title: r.title, url: r.url, repo: 'web' }));
          sourceText += webContextBlock(results, pages, Math.floor(budget * 0.4)).replace(/^\[(\d+)\]/gm, (_m, n) => `[${Number(n) + first}]`);
        }
      }
      if (sources.length) patchMsg(sid, aiId, { sources, ...(thinNote ? { sourcesThin: true } : {}) });
      if (thinNote) sourceText += `\n${thinNote}\n`;

      // 2. Build the request. 0.36 (critique #2): the system prompt is the same for every message of every
      //    chat (soul, style, date, rules, standing instructions), so the engine keeps it read and only reads
      //    what is new. What changes per message (memories that fit it, plugin skills, sources, mounted files,
      //    install or picture help) goes with the newest message as notes, never in front of the conversation.
      const proj = projectRef.current.sid === sid ? projectRef.current.files : [];
      const recall = await buildRecall({
        query: o.query ?? '', sessionId: sid, folderId: session0.folderId, memoryOn: memOn, sessionRecall: s.sessionRecall,
        projectFiles: proj, projectOff: session0.folderOff, budgetChars: Math.floor(budget * 0.5), canSearch: s.agentTools !== false && agentAvailable(),
      });
      usedSkillIds = recall.usedSkills.map((k) => k.id);
      const system = stableSystem(s, session0) + recall.stable;
      let notes = '';
      const lastReply = [...history].reverse().find((m) => m.role === 'assistant')?.content ?? '';
      if (wantsInstall(o.query ?? '')) notes += installInstructions();
      // 0.43: a video is planned here, then made on the Video page after a Yes (like images).
      if (wantsVideo(o.query ?? '', lastReply)) notes += videoInstructions(videoChoices());
      if (wantsImage(o.query ?? '', lastReply)) notes += imageInstructions(imageChoices());
      notes += pluginSystemBlock(o.query ?? '');
      notes += recall.system;
      // 0.38: European vs Brazilian Portuguese, and "just the number" (the personality waits).
      for (const n of replyNotes(o.query ?? '', typeof navigator !== 'undefined' ? navigator.language : '')) notes += `\n\n${n}`;
      notes += contextPayload(session0.context, o.force, Math.max(2000, budget - system.length - notes.length - sourceText.length), o.query ?? '');
      if (sourceText.trim()) {
        notes += `\n\nSources found for this question${o.web ? ' (web results are current as of today; prefer them over your training data for recent facts)' : ''}. Cite them inline as [1], [2]… only when you use them:\n${sourceText}`;
      }
      const ri = recall.info;
      if (ri.memories || ri.sessions || ri.skills.length || ri.projectFiles) patchMsg(sid, aiId, { recall: { ...ri, skillIds: usedSkillIds } });
      const thinkOn = !!o.think && o.think !== 'off';
      patchMsg(sid, aiId, { mode: thinkOn || o.web ? { thinking: thinkOn || undefined, think: thinkOn ? o.think : undefined, web: o.web || undefined } : undefined });

      const turns: ChatTurn[] = withNotes([
        { role: 'system', content: system },
        ...historyTurns(history),
      ], notes);

      // 3. Stream (Thinking mode runs its passes first).
      const nativeThinking = s.llmBackend === 'ollama' && (await modelCapabilities(o.model)).includes('thinking');
      const opts = {
        model: o.model, temperature: s.temperature, topP: s.topP, topK: s.topK, numCtx,
        frequencyPenalty: s.frequencyPenalty, presencePenalty: s.presencePenalty,
        stop: s.stopSequences, seed: s.seed ?? undefined, numPredict: s.maxTokens > 0 ? s.maxTokens : undefined,
        signal: ctrl.signal,
        onRequest: (body: unknown) => setRaw({ request: body, response: null, at: Date.now() }),
        onThinking: (t: string) => {
          if (!tStart) tStart = performance.now();
          thinking += t; tEnd = performance.now();
          patchMsg(sid, aiId, { thinking, thinkingMs: Math.round(tEnd - tStart) });
        },
        onFinal: (chunk: any) => {
          const { message: _m, context: _c, ...meta } = chunk;
          setRaw((r) => ({ request: r?.request ?? null, response: { ...meta, message: { role: 'assistant', content: acc.length > 600 ? `${acc.slice(0, 600)}… (${acc.length} chars)` : acc } }, at: Date.now() }));
          const used = (chunk.prompt_eval_count ?? 0) + (chunk.eval_count ?? 0);
          if (used) patchSession(sid, (x) => ({ ...x, usedTokens: used }));
        },
      };
      const onStats = (st: { tokensPerSec: number; durationMs: number }) => {
        patchMsg(sid, aiId, { tokensPerSec: st.tokensPerSec, durationMs: st.durationMs });
        if (Date.now() - lastReport > 1000) { lastReport = Date.now(); reportActivity({ id: 'main-chat', kind: 'chat', label: `${st.tokensPerSec} tok/s` }); }
      };
      const t0 = performance.now();

      // 3a. With the core: the agent, which can use tools (files, tasks, images, memory, web) and
      // shows each step with its real result. Thinking mode runs there too (analysis → tools → review,
      // core/src/agent/think.ts); the multi-pass pipeline below is only for the browser preview or tools off.
      if (s.agentTools !== false && agentAvailable()) {
        const toCall = (st: AgentStep): ChatToolCall => ({ id: st.id, label: st.label, status: st.status, detail: st.status === 'waiting' ? undefined : st.detail, tool: st.tool, runId: st.runId, ask: st.status === 'waiting' ? st.ask : undefined, always: st.status === 'waiting' ? st.always : undefined, media: st.media, ...(st.data?.empty === true ? { empty: true } : {}), ...(Array.isArray(st.data?.plan) ? { plan: (st.data!.plan as unknown[]).map(String) } : {}), ...(st.status === 'waiting' && st.data?.planAsk ? { planAsk: true } : {}) });
        setRaw({ request: { agent: true, model: o.model, messages: turns.length, web: !!o.web, memory: memOn }, response: null, at: Date.now() });
        const agentSources: ChatSource[] = [];
        let agentThin = false;
        const done = await runAgent({
          model: o.model, prompt: o.query ?? '', chatId: sid,
          messages: turns.map((t) => ({ role: t.role as 'system' | 'user' | 'assistant', content: t.content, images: t.images })),
          options: { temperature: s.temperature, topP: s.topP, topK: s.topK, numCtx, seed: s.seed ?? undefined, numPredict: s.maxTokens > 0 ? s.maxTokens : undefined, stop: s.stopSequences, frequencyPenalty: s.frequencyPenalty, presencePenalty: s.presencePenalty },
          think: thinkOn ? o.think : false,
          memoryOn: memOn, web: !!o.web, folders: session0.folder ? [session0.folder] : [],
        }, (e) => {
          if (e.kind === 'token') { acc += e.text; patchMsg(sid, aiId, { content: acc }); }
          else if (e.kind === 'reset') { acc = acc.slice(0, e.keep); patchMsg(sid, aiId, { content: acc }); }
          else if (e.kind === 'thinking') {
            if (!tStart) tStart = performance.now();
            thinking += e.text; patchMsg(sid, aiId, { thinking, thinkingMs: Math.round(performance.now() - tStart) });
          } else if (e.kind === 'step') {
            // 0.33: pages the agent really read (then search results) become the reply's numbered sources.
            if (e.step.status === 'done' && (e.step.tool === 'web.read' || e.step.tool === 'web.search' || e.step.tool === 'browser.open')) {
              const add = (title: unknown, url: unknown) => { const u = String(url ?? ''); if (/^https?:\/\//.test(u) && !agentSources.some((x) => x.url === u) && agentSources.length < 8) agentSources.push({ n: agentSources.length + 1, title: String(title || u), url: u, repo: 'web' }); };
              if (e.step.tool !== 'web.search') add(e.step.data?.title, e.step.data?.url);
              else { for (const r of (Array.isArray(e.step.data?.results) ? e.step.data!.results : []) as { title?: string; url?: string }[]) add(r.title, r.url); if (e.step.data?.thin) agentThin = true; }
              if (!sources.length) patchMsg(sid, aiId, { sources: [...agentSources], ...(agentThin && agentSources.length < 3 ? { sourcesThin: true } : {}) });
            }
            const k = tools.findIndex((t) => t.id === e.step.id);
            if (k < 0) tools.push(toCall(e.step)); else tools[k] = toCall(e.step);
            patchMsg(sid, aiId, { tools: [...tools] });
            reportActivity({ id: 'main-chat', kind: 'chat', label: e.step.label });
          } else if (e.kind === 'stats') {
            onStats({ tokensPerSec: e.tokensPerSec, durationMs: e.durationMs });
            if (e.promptTokens || e.evalTokens) patchSession(sid, (x) => ({ ...x, usedTokens: (e.promptTokens ?? 0) + (e.evalTokens ?? 0) }));
          }
        }, ctrl.signal);
        if (done.content && done.content !== acc.trim()) { acc = done.content; patchMsg(sid, aiId, { content: acc }); }
        if (done.unverified.length) patchMsg(sid, aiId, { unverified: done.unverified });
        setRaw((r) => ({ request: r?.request ?? null, response: { agent: true, mode: done.mode, steps: done.steps, unverified: done.unverified }, at: Date.now() }));
      } else {
        const stream = thinkOn
          ? thinkingStream(turns, { ...opts, nativeThinking, level: o.think! }, {
            onStage: (id, status, detail) => {
              const label = STAGES.find((x) => x.id === id)!.label;
              const k = tools.findIndex((t) => t.label === label);
              if (k < 0) tool(label, detail); else toolDone(tools[k].id, status === 'running' ? 'done' : status, detail);
              reportActivity({ id: 'main-chat', kind: 'chat', label });
            },
            onThinking: (text) => { thinking = text; patchMsg(sid, aiId, { thinking, thinkingMs: Math.round(performance.now() - t0) }); },
          }, onStats)
          : llm.streamChat(turns, opts, onStats);
        for await (const token of stream) { acc += token; patchMsg(sid, aiId, { content: acc }); }
      }

      // 4. Rethink (Nemotron, right panel): the model reviews its own answer and writes it again, keeping
      //    the earlier versions under the reply. Each round sees the conversation, its last answer and the request.
      const rounds = rethinkRounds(o.model, s.rethink);
      const drafts: string[] = [];
      for (let r = 2; r <= rounds && acc.trim() && !ctrl.signal.aborted; r++) {
        drafts.push(acc);
        const step = tool(`Rethinking (${r - 1} of ${rounds - 1})`);
        patchMsg(sid, aiId, { drafts: [...drafts] });
        let next = '';
        const again = llm.streamChat([...turns, { role: 'assistant', content: acc }, { role: 'user', content: rethinkRequest(r, rounds) }], opts, onStats);
        try { for await (const token of again) { next += token; patchMsg(sid, aiId, { content: next }); } }
        catch (e) {
          // Stopped or failed half-way: keep the last complete answer.
          patchMsg(sid, aiId, { content: acc, drafts: drafts.slice(0, -1).length ? drafts.slice(0, -1) : undefined });
          toolDone(step, ctrl.signal.aborted ? 'done' : 'error', ctrl.signal.aborted ? 'stopped; kept the previous answer' : (e as Error).message);
          break;
        }
        if (next.trim()) acc = next.trim(); else patchMsg(sid, aiId, { content: acc });
        toolDone(step, 'done', next.trim() ? undefined : 'kept the previous answer');
      }
    } catch (e) {
      if (!ctrl.signal.aborted) {
        const msg = (e as Error).message;
        tools.filter((t) => t.status === 'running').forEach((t) => toolDone(t.id, 'error'));
        patchMsg(sid, aiId, { content: acc ? `${acc}\n\n_(${msg})_` : `Couldn't get a reply. ${msg}` });
      }
    } finally {
      const was = ctrl.signal.aborted;
      patchMsg(sid, aiId, { isStreaming: false, interrupted: was || undefined });
      if (abort.current === ctrl) { abort.current = null; setIsStreaming(false); agentPool.setForegroundBusy(false); }
      reportActivity({ id: 'main-chat', kind: 'chat', label: 'Done', done: true });
    }

    if (!ctrl.signal.aborted && acc) afterReply(sid, aiId, o, usedSkillIds);
    if (!ctrl.signal.aborted && acc) autoRename(sid, aiId, acc);
    // 0.18.0: the first chat that works starts the Pro trial (nothing happens while Pro isn't launched).
    if (!ctrl.signal.aborted && acc) noteChatSuccess();

    if (setRef.current.autoReadResponses && acc && !ctrl.signal.aborted) {
      try {
        // The voice in use on the Voice page (Lotus's engine), else Voicebox, else the system voice.
        const { speak } = await import('../voice/voice');
        void speak(acc);
      } catch { /* read-aloud is best effort */ }
    }
  }, [patchMsg, patchSession, afterReply, autoRename]);

  const start = useCallback((sid: string, aiId: string, o: GenOpts) => {
    const p = generate(sid, aiId, o);
    run.current = p;
    return p;
  }, [generate]);

  const stop = useCallback(() => abort.current?.abort(), []);

  const genOpts = (s: ChatSession, model: string, text: string, force?: string[]): GenOpts =>
    // 0.27: privacy mode: no web search, whatever the chat's Web button says.
    ({ model, search: s.searchSources, web: s.webSearch && !privacyOn(), think: thinkLevelOf(s), force, query: text.replace(/\s+/g, ' ').slice(0, 400) });

  /** Reads attachments: images → vision payload; text/code → mounted context files. */
  const readFiles = async (files: File[]) => {
    const images: string[] = [], refs: ChatMessage['files'] = [], ctx: ContextItem[] = [], errors: string[] = [];
    const chunk = hardware.get().plan.chunkChars;
    for (const f of files) {
      if (f.type.startsWith('image/')) { images.push(await fileToBase64(f)); refs.push({ name: f.name, kind: 'image', url: URL.createObjectURL(f) }); }
      else {
        // PDFs, Word, PowerPoint, Excel, OpenDocument, EPUB, RTF, HTML, text and code (lib/docText.ts).
        try {
          const text = await documentText(f);
          if (text === null) errors.push(`${f.name}: Lotus can read ${READABLE}; this kind of file isn't one of them.`);
          else { ctx.push(contextItemFromText(f.name, text, chunk)); refs.push({ name: f.name, kind: 'text' }); }
        } catch (e) { errors.push(e instanceof Error ? e.message : `${f.name}: couldn't be read.`); }
      }
    }
    return { images, refs, ctx, errors };
  };

  /** Feedback on a reply that used skills: a correction rewrites the skill, thanks counts a win. */
  const skillFeedback = (s: ChatSession, text: string) => {
    if (!memoryOnFor(s) || !setRef.current.autoSkills) return;
    const prev = [...s.messages].reverse().find((m) => m.role === 'assistant');
    const ids = prev?.recall?.skillIds ?? [];
    if (!ids.length) return;
    if (correction(text)) {
      const turns = [...s.messages.map((m) => ({ role: m.role, content: m.content })), { role: 'user' as const, content: text }];
      memoryStore.get().skills.filter((k) => ids.includes(k.id)).slice(0, 1).forEach((k) => void refineSkill(k, turns).catch(() => undefined));
    } else if (positiveFeedback(text)) void recordWin(ids);
  };

  const send = useCallback(async (text: string, o: SendOptions = {}): Promise<string[]> => {
    const sid = (ref.current.find((s) => s.id === activeId) ?? ref.current[0]).id;
    // Steer: interrupt the running reply, keep what it said so far, and continue from the new instruction.
    if (abort.current) { abort.current.abort(); await run.current?.catch(() => undefined); }
    const s = ref.current.find((x) => x.id === sid)!;
    const { images, refs, ctx, errors } = await readFiles(o.files ?? []);
    if (!text.trim() && !images.length && !ctx.length) return errors;
    const stamp = Date.now();
    const model = o.modelOverride || setRef.current.selectedModel;
    const user: ChatMessage = { id: `user-${stamp}`, role: 'user', content: text, timestamp: now(), images: images.length ? images : undefined, files: refs.length ? refs : undefined };
    const ai: ChatMessage = { id: `assistant-${stamp}`, role: 'assistant', content: '', timestamp: now(), isStreaming: true };

    skillFeedback(s, text);
    // Explicit memory / standing-instruction requests (only while memory is on, never in incognito).
    const hit = memoryOnFor(s) ? detectMemory(text) : null;
    if (hit) {
      const item: MemoryItem = { id: uid('mem'), text: hit.text, kind: hit.kind, ts: stamp, updated: stamp, source: 'user', uses: 0, why: 'You asked Lotus to remember this', fromChat: sid };
      void memoryStore.putMemories([item]);
      ai.memoryEvent = { kind: hit.kind, text: hit.text, itemId: item.id, status: 'saved' };
    }
    patchSession(sid, (x) => ({
      ...x, updatedAt: 'Just now', ts: stamp, model,
      ...(x.messages.length === 0 || x.title === 'New conversation'
        ? (() => { const t = text.replace(/\s+/g, ' ').trim().slice(0, 40) || refs[0]?.name || 'New conversation'; return { title: t, autoTitle: t }; })()
        : {}),
      context: [...(x.context ?? []), ...ctx],
      // 0.25: after "Go back to here", the new message starts another version at that point.
      // 0.29: a comparison nobody picked from keeps its combined reply (or first answer) first.
      messages: appendAfterRewind(settleCompare(x.messages), x.rewindAt, [user, ai]), rewindAt: undefined,
    }));
    void start(sid, ai.id, genOpts(s, model, text, o.forceFiles));
    return errors;
  }, [activeId, patchSession, start]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 0.29 Compare and combine ──────────────────────────────────────────
  /** The system prompt for a comparison answer: the soul, the personality, the reply style and the chat's files. */
  const compareSystem = (session: ChatSession, personalityId: string) => {
    const s = setRef.current;
    const budget = Math.max(4000, hardware.get().plan.contextBudgetTokens * 4);
    let system = `${s.systemPrompt}${personalityBlock(findPersonality(s.personalities, personalityId || session.personalityId))}${replyStyleBlock(replyStyleOf(session.replyStyle, s.replyStyle))}\n\nToday's date is ${new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}. Format replies with GitHub Flavored Markdown when it helps (tables, task lists, code blocks).${LANGUAGE_RULE}`;
    system += contextPayload(session.context, undefined, Math.max(2000, budget - system.length));
    return system;
  };
  const toTurns = (ms: ChatMessage[]): ChatTurn[] => ms.filter((m) => m.content || m.images?.length).map((m) => ({ role: m.role === 'system' ? 'system' : m.role, content: m.content, images: m.images }) as ChatTurn);

  /** Starts a comparison (or a side-by-side turn): Stop and the busy state work as for any reply. */
  const beginRun = () => {
    const ctrl = new AbortController();
    abort.current = ctrl;
    setIsStreaming(true);
    agentPool.setForegroundBusy(true);
    reportActivity({ id: 'main-chat', kind: 'chat', label: 'Comparing answers' });
    return ctrl;
  };
  const endRun = (ctrl: AbortController) => {
    if (abort.current === ctrl) { abort.current = null; setIsStreaming(false); agentPool.setForegroundBusy(false); }
    reportActivity({ id: 'main-chat', kind: 'chat', label: 'Done', done: true });
  };

  const compareGen = useCallback(async (sid: string, aiId: string, targets: CompareTarget[], combiner: CompareTarget | null, question: string) => {
    const ctrl = beginRun();
    const s0 = ref.current.find((x) => x.id === sid)!;
    const idx = s0.messages.findIndex((m) => m.id === aiId);
    const history = toTurns(s0.messages.slice(0, idx));
    const patchCompare = (fn: (c: NonNullable<ChatMessage['compare']>) => NonNullable<ChatMessage['compare']>) => patchMsg(sid, aiId, (m) => (m.compare ? { compare: fn(m.compare) } : {}));
    const patchA = (i: number, p: Partial<CompareAnswer>) => patchCompare((c) => ({ ...c, answers: c.answers.map((a, k) => (k === i ? { ...a, ...p } : a)) }));
    let content = '';
    try {
      await runAnswers(targets, (t) => [{ role: 'system', content: compareSystem(s0, t.personalityId) }, ...history], { patch: patchA }, ctrl.signal, {
        canPair: storeMode() === 'core', currentUrl: setRef.current.llamacppUrl, onHow: (how) => patchCompare((c) => ({ ...c, how })),
      });
      // Mixture of agents: one model reads every answer and writes one reply from the best parts.
      if (combiner && !ctrl.signal.aborted) {
        const now = ref.current.find((x) => x.id === sid)?.messages.find((m) => m.id === aiId);
        const done = finished(now?.compare);
        if (done.length < 2) patchCompare((c) => ({ ...c, combine: c.combine && { ...c.combine, status: 'error', error: 'Combining needs at least two answers, and fewer than two finished.' } }));
        else {
          patchCompare((c) => ({ ...c, combine: c.combine && { ...c.combine, status: 'loading' } }));
          const turns: ChatTurn[] = [{ role: 'system', content: compareSystem(s0, combiner.personalityId) }, ...history.slice(0, -1), { role: 'user', content: combineRequest(question, done.map((a) => a.content)) }];
          const numCtx = Math.min(32768, Math.max(8192, Math.ceil(turns.reduce((n, t) => n + t.content.length, 0) / 3.5 / 4096 + 1) * 4096));
          content = await streamTarget(combiner, turns, { numCtx, signal: ctrl.signal, currentUrl: setRef.current.llamacppUrl }, {
            onThinking: () => patchCompare((c) => ({ ...c, combine: c.combine && { ...c.combine, status: 'thinking' } })),
            onToken: (acc) => { patchMsg(sid, aiId, { content: acc }); patchCompare((c) => (c.combine?.status === 'writing' ? c : { ...c, combine: c.combine && { ...c.combine, status: 'writing' } })); },
            onStats: (st) => patchMsg(sid, aiId, { tokensPerSec: st.tokensPerSec, durationMs: st.durationMs }),
          });
          patchCompare((c) => ({ ...c, combine: c.combine && { ...c.combine, status: content.trim() ? 'done' : 'error', error: content.trim() ? undefined : 'The model gave an empty reply.' } }));
        }
      }
    } catch (e) {
      const msg = (e as Error).message;
      patchCompare((c) => ({ ...c, combine: c.combine && c.combine.status !== 'done' ? { ...c.combine, status: ctrl.signal.aborted ? 'stopped' : 'error', error: ctrl.signal.aborted ? undefined : msg } : c.combine }));
    } finally {
      patchMsg(sid, aiId, { isStreaming: false, interrupted: ctrl.signal.aborted || undefined });
      if (ctrl.signal.aborted) patchMsg(sid, aiId, (m) => (m.compare ? { compare: stopCompare({ ...m, compare: m.compare }).compare } : {}));
      endRun(ctrl);
    }
    if (!ctrl.signal.aborted && content) autoRename(sid, aiId, content);
  }, [patchMsg, autoRename]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Ask once, get two or three answers (and, with a combiner, one reply made from them). */
  const sendCompare = useCallback(async (text: string, o: { files?: File[]; targets: CompareTarget[]; combiner?: CompareTarget | null; blind?: boolean }): Promise<string[]> => {
    const sid = (ref.current.find((s) => s.id === activeId) ?? ref.current[0]).id;
    if (abort.current) { abort.current.abort(); await run.current?.catch(() => undefined); }
    const { images, refs, ctx, errors } = await readFiles(o.files ?? []);
    if (!text.trim() && !images.length) return errors;
    if (o.targets.length < 2) return [...errors, 'Pick at least two models or presets to compare in Compare.'];
    const stamp = Date.now();
    const user: ChatMessage = { id: `user-${stamp}`, role: 'user', content: text, timestamp: now(), images: images.length ? images : undefined, files: refs.length ? refs : undefined };
    const ai: ChatMessage = {
      id: `assistant-${stamp}`, role: 'assistant', content: '', timestamp: now(), isStreaming: true,
      compare: {
        answers: o.targets.map((t) => ({ key: t.key, label: t.label, where: t.where, model: t.model, remote: t.remote, content: '', status: 'waiting' })),
        ...(o.combiner ? { combine: { label: o.combiner.label, where: o.combiner.where, status: 'waiting' as const } } : {}),
        ...(o.blind ? { blind: { order: blindOrder(o.targets.length) } } : {}),
      },
    };
    patchSession(sid, (x) => ({
      ...x, updatedAt: 'Just now', ts: stamp, model: o.targets[0].model,
      ...(x.messages.length === 0 || x.title === 'New conversation'
        ? (() => { const t = text.replace(/\s+/g, ' ').trim().slice(0, 40) || 'Compare'; return { title: t, autoTitle: t }; })()
        : {}),
      context: [...(x.context ?? []), ...ctx],
      messages: appendAfterRewind(settleCompare(x.messages), x.rewindAt, [user, ai]), rewindAt: undefined,
    }));
    const p = compareGen(sid, ai.id, o.targets, o.combiner ?? null, text);
    run.current = p;
    return errors;
  }, [activeId, patchSession, compareGen]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Keep one answer of the last comparison (or the combined reply); the others stay as its other versions. */
  const keepCompared = useCallback((msgId: string, choice: number | 'combined') => {
    // 0.41: a pick in a blind test counts on the scoreboard in Models.
    const s0 = ref.current.find((x) => x.id === activeId);
    const j = s0?.messages.findIndex((m) => m.id === msgId) ?? -1;
    const rec = j > 0 && s0 ? blindPick(s0.messages[j], s0.messages[j - 1].content, choice) : null;
    if (rec) addScore(rec);
    patchSession(activeId, (s) => ({ ...s, messages: keepAnswer(s.messages, msgId, choice) }));
  }, [activeId, patchSession]);

  // ── 0.29 Two chats side by side ───────────────────────────────────────
  /** A new side-by-side chat with these two models (presets, 'current' or 'model:<id>'). */
  const newSplit = useCallback((picks: [string, string], labels: [string, string]) => {
    const s = newSession(setRef.current.selectedModel, { title: `${labels[0]} and ${labels[1]}`.slice(0, 60), autoTitle: '', split: { picks, labels } });
    mutate((p) => [s, ...p]); setActiveId(s.id); return s;
  }, [mutate]);

  /** One message to both sides; each side answers from its own conversation. */
  const sendSplit = useCallback(async (text: string, targets: [CompareTarget, CompareTarget], files: File[] = []): Promise<string[]> => {
    const sid = (ref.current.find((s) => s.id === activeId) ?? ref.current[0]).id;
    if (abort.current) { abort.current.abort(); await run.current?.catch(() => undefined); }
    const { images, refs, ctx, errors } = await readFiles(files);
    if (!text.trim() && !images.length) return errors;
    const stamp = Date.now();
    const user: ChatMessage = { id: `user-${stamp}`, role: 'user', content: text, timestamp: now(), images: images.length ? images : undefined, files: refs.length ? refs : undefined };
    const ids = [`assistant-${stamp}-l`, `assistant-${stamp}-r`];
    const replies: ChatMessage[] = targets.map((t, k) => ({ id: ids[k], role: 'assistant', content: '', timestamp: now(), isStreaming: true, lane: k as 0 | 1, from: `${t.label} · ${t.where}` }));
    patchSession(sid, (x) => ({ ...x, updatedAt: 'Just now', ts: stamp, context: [...(x.context ?? []), ...ctx], messages: [...x.messages, user, ...replies] }));
    const p = (async () => {
      const ctrl = beginRun();
      const s0 = ref.current.find((x) => x.id === sid)!;
      const upto = s0.messages.findIndex((m) => m.id === ids[0]);
      const before = s0.messages.slice(0, upto);
      try {
        await runAnswers(targets, (t, k) => [{ role: 'system', content: compareSystem(s0, t.personalityId) }, ...toTurns(laneHistory(before, k as 0 | 1))], {
          patch: (k, a) => patchMsg(sid, ids[k], (m) => ({
            ...(a.content !== undefined ? { content: a.content } : {}),
            ...(a.tokensPerSec ? { tokensPerSec: a.tokensPerSec } : {}),
            ...('note' in a ? { wait: a.note } : {}),
            ...(a.status === 'done' || a.status === 'error' || a.status === 'stopped' ? { isStreaming: false, wait: undefined, interrupted: a.status === 'stopped' || undefined } : {}),
            ...(a.status === 'error' ? { content: m.content ? `${m.content}\n\n_(${a.error})_` : `Couldn't get a reply. ${a.error ?? ''}`.trim() } : {}),
          })),
        }, ctrl.signal, { canPair: storeMode() === 'core', currentUrl: setRef.current.llamacppUrl });
      } finally {
        ids.forEach((id) => patchMsg(sid, id, (m) => (m.isStreaming ? { isStreaming: false, wait: undefined, interrupted: true } : {})));
        endRun(ctrl);
      }
    })();
    run.current = p;
    return errors;
  }, [activeId, patchSession, patchMsg]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Carry on with one side as an ordinary chat (its model becomes the chat's model). */
  const splitToChat = useCallback((lane: 0 | 1, model: string) => {
    const s = ref.current.find((x) => x.id === activeId);
    if (!s?.split) return null;
    const label = s.split.labels?.[lane] ?? model;
    const msgs = laneHistory(s.messages, lane).map(({ lane: _l, ...m }) => ({ ...m, isStreaming: false }));
    const c = newSession(model, { title: `${s.title} (${label})`.slice(0, 80), messages: msgs, personalityId: s.personalityId });
    mutate((p) => [c, ...p]); setActiveId(c.id);
    if (memoryOnFor(c)) void memoryStore.index(indexable(c, c.messages));
    return c;
  }, [activeId, mutate]);

  const regenerate = useCallback(async (msgId: string) => {
    const s = ref.current.find((x) => x.id === activeId) ?? ref.current[0];
    const j = s.messages.findIndex((m) => m.id === msgId);
    if (j < 1 || s.messages[j].role !== 'assistant') return;
    if (abort.current) { abort.current.abort(); await run.current?.catch(() => undefined); }
    const user = ref.current.find((x) => x.id === s.id)!.messages[j - 1];
    const ai: ChatMessage = { id: `assistant-${Date.now()}`, role: 'assistant', content: '', timestamp: now(), isStreaming: true };
    patchSession(s.id, (x) => ({ ...x, messages: addBranch(x.messages, j - 1, [user, ai]), rewindAt: undefined }));
    void start(s.id, ai.id, genOpts(s, setRef.current.selectedModel, user.content));
  }, [activeId, patchSession, start]); // eslint-disable-line react-hooks/exhaustive-deps

  const editMessage = useCallback(async (msgId: string, text: string) => {
    const s = ref.current.find((x) => x.id === activeId) ?? ref.current[0];
    const i = s.messages.findIndex((m) => m.id === msgId);
    if (i < 0 || s.messages[i].role !== 'user') return;
    if (abort.current) { abort.current.abort(); await run.current?.catch(() => undefined); }
    const old = ref.current.find((x) => x.id === s.id)!.messages[i];
    const user: ChatMessage = { ...old, id: `user-${Date.now()}`, content: text, branch: undefined };
    const ai: ChatMessage = { id: `assistant-${Date.now()}`, role: 'assistant', content: '', timestamp: now(), isStreaming: true };
    patchSession(s.id, (x) => ({ ...x, messages: addBranch(x.messages, i, [user, ai]), rewindAt: undefined }));
    void start(s.id, ai.id, genOpts(s, setRef.current.selectedModel, text));
  }, [activeId, patchSession, start]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The user clicked an option on a reply's choices card: record it and send it as their message. */
  const answerPoll = useCallback((msgId: string, text: string) => {
    if (!text.trim()) return Promise.resolve([] as string[]);
    patchMsg(activeId, msgId, { pollAnswer: text });
    return send(text);
  }, [activeId, patchMsg, send]);

  /** Allow or Deny on an install the model proposed. Nothing is downloaded unless the user allows it. */
  const decideInstall = useCallback(async (msgId: string, target: InstallTarget, allow: boolean) => {
    const sid = ref.current.find((x) => x.messages.some((m) => m.id === msgId))?.id ?? activeId;
    if (!allow) { patchMsg(sid, msgId, { install: { status: 'denied' } }); return; }
    patchMsg(sid, msgId, { install: { status: 'allowed' } });
    try { await installTarget(target); }
    catch (e) { patchMsg(sid, msgId, { install: { status: 'failed', error: (e as Error).message } }); }
  }, [activeId, patchMsg]);

  /** Yes / No on an image the model proposed; Yes is carried out by App (it opens Images). */
  const decideImage = useCallback((msgId: string, yes: boolean) => {
    const sid = ref.current.find((x) => x.messages.some((m) => m.id === msgId))?.id ?? activeId;
    patchMsg(sid, msgId, { imageGen: { status: yes ? 'yes' : 'no' } });
  }, [activeId, patchMsg]);

  /** Yes / No on a video the model planned (0.43); Yes is carried out by App (it opens Video). */
  const decideVideo = useCallback((msgId: string, yes: boolean) => {
    const sid = ref.current.find((x) => x.messages.some((m) => m.id === msgId))?.id ?? activeId;
    patchMsg(sid, msgId, { videoGen: { status: yes ? 'yes' : 'no' } });
  }, [activeId, patchMsg]);

  /** Allow or Deny on an agent step that asked for permission. */
  const decideAgentStep = useCallback((msgId: string, step: ChatToolCall, allow: boolean, always = false, change = '') => {
    if (!step.runId) return;
    const sid = ref.current.find((x) => x.messages.some((m) => m.id === msgId))?.id ?? activeId;
    patchMsg(sid, msgId, (m) => ({ tools: m.tools?.map((t) => (t.id === step.id ? { ...t, status: allow ? 'running' : 'denied', ask: undefined, always: undefined, planAsk: undefined, detail: allow ? undefined : change ? `You asked for changes: ${change}` : 'You said no' } : t)) }));
    void decideStep(step.runId, step.id, allow, always, change).catch(() => undefined);
  }, [activeId, patchMsg]);

  const switchTo = useCallback((msgId: string, dir: -1 | 1) => {
    if (abort.current) abort.current.abort();
    patchSession(activeId, (x) => { const i = x.messages.findIndex((m) => m.id === msgId); return i < 0 ? x : { ...x, messages: switchBranch(x.messages, i, dir), rewindAt: undefined }; });
  }, [activeId, patchSession]);

  /** 0.25: "Go back to here": show the chat up to this message; nothing is deleted. */
  const rewindTo = useCallback((msgId: string) => {
    if (abort.current) abort.current.abort();
    patchSession(activeId, (x) => { const at = rewindIndex(x.messages, msgId); return at === null ? { ...x, rewindAt: undefined } : { ...x, rewindAt: at }; });
  }, [activeId, patchSession]);
  const cancelRewind = useCallback(() => patchSession(activeId, (x) => ({ ...x, rewindAt: undefined })), [activeId, patchSession]);

  /** 0.25: a new chat with this chat's messages up to `msgId`. */
  const branchChat = useCallback((msgId: string) => {
    const s = ref.current.find((x) => x.id === activeId);
    const extra = s && branchFrom(s, msgId);
    if (!extra) return null;
    const b = newSession(s.model || setRef.current.selectedModel, extra);
    mutate((p) => [b, ...p]); setActiveId(b.id);
    void memoryStore.index(indexable(b, b.messages));
    return b;
  }, [activeId, mutate]);

  const rateMemory = useCallback((msgId: string, verdict: 'confirmed' | 'forgotten') => {
    const m = ref.current.flatMap((s) => s.messages).find((x) => x.id === msgId);
    if (!m?.memoryEvent) return;
    if (verdict === 'forgotten') void memoryStore.deleteMemory(m.memoryEvent.itemId);
    patchMsg(activeId, msgId, { memoryEvent: { ...m.memoryEvent, status: verdict } });
  }, [activeId, patchMsg]);

  /** Thumbs up / down on a reply (see chat/feedback.ts). Clicking the chosen thumb again clears it. */
  const rateReply = useCallback((msgId: string, v: Feedback) => {
    const s = ref.current.find((x) => x.messages.some((m) => m.id === msgId));
    const i = s ? s.messages.findIndex((m) => m.id === msgId) : -1;
    if (!s || i < 0) return;
    const m = s.messages[i];
    const next = m.feedback === v ? null : v;
    const ids = m.recall?.skillIds ?? [];
    const effect = feedbackEffect(m.feedback, next, ids.length > 0, memoryOnFor(s) && setRef.current.autoSkills);
    patchMsg(s.id, msgId, { feedback: next ?? undefined, feedbackNote: feedbackNote(next, effect) ?? undefined });
    if (effect === 'win') void recordWin(ids);
    if (effect === 'refine') {
      const turns = [...s.messages.slice(0, i + 1).map((x) => ({ role: x.role, content: x.content })), { role: 'user' as const, content: 'That answer was not helpful.' }];
      memoryStore.get().skills.filter((k) => ids.includes(k.id)).slice(0, 1).forEach((k) => void refineSkill(k, turns).catch(() => undefined));
    }
  }, [patchMsg]);

  /** 0.33 "Save this as a skill": a skill from the chat up to this reply and the steps the agent took. */
  const saveSkill = useCallback(async (msgId: string) => {
    const s = ref.current.find((x) => x.messages.some((m) => m.id === msgId));
    const i = s ? s.messages.findIndex((m) => m.id === msgId) : -1;
    if (!s || i < 0) return;
    const m = s.messages[i];
    patchMsg(s.id, msgId, { skillSaved: { status: 'saving' } });
    const steps = (m.tools ?? []).filter((t) => t.status === 'done').map((t) => `${t.tool ?? t.label}: ${t.detail ?? t.label}`);
    try {
      const r = await saveAsSkill(s.messages.slice(0, i + 1).map((x) => ({ role: x.role, content: x.content })), steps);
      patchMsg(s.id, msgId, { skillSaved: 'error' in r ? { status: 'error', error: r.error } : { status: 'saved', id: r.id, name: r.name } });
    } catch (e) { patchMsg(s.id, msgId, { skillSaved: { status: 'error', error: (e as Error).message } }); }
  }, [patchMsg]);

  const setMemory = useCallback((list: MemoryItem[] | ((p: MemoryItem[]) => MemoryItem[])) => {
    const next = typeof list === 'function' ? list(memoryStore.get().memories) : list;
    void memoryStore.setMemories(next);
  }, []);

  /** The memory toggle: suspends or resumes recall and learning for this chat, effective immediately. */
  const toggleMemory = useCallback((id: string) => {
    patchSession(id, (s) => ({ ...s, memoryOff: !s.memoryOff }));
    const s = ref.current.find((x) => x.id === id);
    // Resuming: make this chat's messages searchable now (they were not indexed while memory was off).
    if (s && memoryOnFor(s)) void memoryStore.index(indexable(s, s.messages));
  }, [patchSession]);

  // ── Threads, folders, context ────────────────────────────────────────────
  const newChat = useCallback((extra: Partial<ChatSession> = {}) => {
    const d = setRef.current.defaultPersonality;
    // 0.39 (critique #14): Web was still on in the next new chat. A new chat starts with Web off, whatever came before.
    const s = newSession(setRef.current.selectedModel, { ...(d ? { personalityId: d } : {}), webSearch: false, ...extra });
    mutate((p) => [s, ...p]); setActiveId(s.id); return s;
  }, [mutate]);

  // 0.20: one rule for empty threads on every page. Like an empty image generation, an empty chat you
  // leave without writing anything is dropped (it used to stay as "New conversation" forever). Chats with
  // a folder, attached files or a title you typed are kept.
  useEffect(() => {
    if (!ref.current.some((x) => x.id === activeId)) return;
    const blank = (x: ChatSession) => x.id !== activeId && !x.messages.length && !x.pinned && !x.folderId && !x.folder && !x.context?.length && (!x.title || x.title === 'New conversation' || !!x.split);
    if (ref.current.some(blank)) mutate((p) => p.filter((x) => !blank(x)));
  }, [activeId, mutate]);

  const deleteChat = useCallback((id: string) => {
    void memoryStore.forgetSession(id);
    const rest = ref.current.filter((s) => s.id !== id);
    if (!rest.length) { const s = newSession(setRef.current.selectedModel); mutate(() => [s]); setActiveId(s.id); return; }
    mutate(() => rest);
    if (activeId === id) setActiveId(rest[0].id);
  }, [activeId, mutate]);

  const clearChat = useCallback(() => { stop(); void memoryStore.forgetSession(activeId); patchSession(activeId, (s) => ({ ...s, messages: [], title: 'New conversation', autoTitle: undefined, usedTokens: 0 })); }, [activeId, patchSession, stop]);

  const importMessages = useCallback((msgs: { role: 'user' | 'assistant'; content: string }[]) => {
    const s = newSession(setRef.current.selectedModel, {
      title: (msgs.find((m) => m.role === 'user')?.content ?? 'From the island').slice(0, 40),
      messages: msgs.map((m, i) => ({ id: `imp-${Date.now()}-${i}`, role: m.role, content: m.content, timestamp: now() })),
    });
    mutate((p) => [s, ...p]); setActiveId(s.id);
    void memoryStore.index(indexable(s, s.messages));
  }, [mutate]);

  // 0.36 (critique #2): while the user types, the engine reads the system prompt, the tools and the
  // conversation so far (and loads the model if it isn't loaded), so the reply starts as soon as they send.
  // Once per chat state: the same request as the real reply (generate) up to the new message.
  const warmed = useRef('');
  const warm = useCallback(() => {
    const s = setRef.current;
    const session = ref.current.find((x) => x.id === activeId);
    const model = s.selectedModel;
    if (!session || !model || abort.current || s.agentTools === false || !agentAvailable()) return;
    const memOn = memoryOnFor(session);
    const o = genOpts(session, model, '');
    const key = JSON.stringify([session.id, session.messages.length, session.messages[session.messages.length - 1]?.content.length ?? 0, model, o.think, o.web, memOn, session.folder ?? '', session.personalityId ?? '', session.replyStyle ?? '', s.systemPrompt.length, new Date().toDateString()]);
    if (warmed.current === key) return;
    warmed.current = key;
    const budget = Math.max(4000, hardware.get().plan.contextBudgetTokens * 4);
    const proj = projectRef.current.sid === session.id ? projectRef.current.files : [];
    const system = stableSystem(s, session) + stableRecall({ projectFiles: proj, projectOff: session.folderOff, memoryOn: memOn, budgetChars: Math.floor(budget * 0.5), sessionId: session.id }).text;
    const turns = [{ role: 'system' as const, content: system }, ...historyTurns(session.messages), { role: 'user' as const, content: '' }];
    const think = o.think && o.think !== 'off' ? o.think : false;
    warmAgent({
      model, prompt: '', chatId: session.id,
      messages: turns.map((t) => ({ role: t.role as 'system' | 'user' | 'assistant', content: t.content, images: t.images })),
      options: { numCtx: effectiveNumCtx() },
      think, memoryOn: memOn, web: !!o.web, folders: session.folder ? [session.folder] : [],
    });
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const addContext = useCallback((item: ContextItem) => patchSession(activeId, (s) => ({ ...s, context: [...(s.context ?? []), item] })), [activeId, patchSession]);
  const patchContext = useCallback((fn: (c: ContextItem[]) => ContextItem[]) => patchSession(activeId, (s) => ({ ...s, context: fn(s.context ?? []) })), [activeId, patchSession]);
  const setProjectContext = useCallback((sid: string, files: ContextFile[]) => { projectRef.current = { sid, files }; }, []);

  return {
    sessions, active, activeId: active?.id ?? '', setActiveId, folders, setFolders, memory, setMemory, isStreaming, raw,
    send, sendCompare, keepCompared, newSplit, sendSplit, splitToChat, answerPoll, decideInstall, decideImage, decideVideo, decideAgentStep, saveSkill, stop, regenerate, editMessage, switchTo, rewindTo, cancelRewind, branchChat, rateMemory, rateReply, newChat, deleteChat, clearChat, importMessages,
    patchSession, addContext, patchContext, estimateTokens, toggleMemory, setProjectContext, warm,
  };
}
