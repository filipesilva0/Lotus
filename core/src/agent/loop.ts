// The agent loop: one loop for every place that talks to a model with tools (Chat today; Tasks,
// routines, the island and the messaging gateway next).
//
//   model turn → tool calls? → for each: deny rules → approval → run → result back to the model → …
//   final text → "no step, no claim" check → (once) ask the model to fix a claim it didn't back → done
//
// Native tool calling when Ollama says the model has the `tools` capability; otherwise tool tags
// (agent/tags.ts) that any model can follow.

import { chatTurn, ChatOpts, llamaThinks, ollamaCapabilities, ToolsUnsupported, WireMsg } from './llm';
import { checkArgs, fromWire, Registry, toWire, wireTools } from './registry';
import { alwaysRuleFor, decide, Rule } from './policy';
import { claimText, unbackedClaims } from './claims';
import { checkReferences, claimsSources, cleanReferences, refusalText, SeenSources, urlsIn } from './sources';
import { parseTags, TagFilter, tagInstructions } from './tags';
import { callsInText } from './textCalls';
import { analysePrompt, isNoIssues, reviewPrompt, reviewFix, stepsDigest, templateThinks, thinkLevel, thinkPlan, type ThinkLevel } from './think';
import type { AgentEvent, ApprovalMode, Step, Tool, ToolCtx, ToolResult } from './types';
import { changedBy, CHANGES_BEFORE_CHECK, MAX_CHECK_ROUNDS, type CheckReport } from './checks';
import { compact, tokensOf } from './compact';

export interface AgentRequest {
  runId: string;
  model: string;
  /** System prompt first, then the conversation, ending with the user's message. */
  messages: WireMsg[];
  /** Tool names this run may use (the registry filtered by what's on for the chat). */
  tools: Tool[];
  approval: ApprovalMode;
  rules: Rule[];
  /** Allow rules (Always allow), read at each call so one saved mid-run counts for the rest of it. */
  allow?: () => Rule[];
  maxTurns?: number;
  /** Ollama capabilities when the caller already knows them (tests). */
  capabilities?: string[];
  /** Thinking level (0.24; `true` = High): a thinking turn before acting and reviews of the answer after (think.ts `thinkPlan`). */
  think?: boolean | ThinkLevel;
  /** 0.21: false when the model can't see pictures (a built-in model without a vision projector). */
  vision?: boolean;
  /** 0.27: show the plan first (plan.set) and wait for the user's OK before changing anything. */
  planFirst?: boolean;
  /** 0.27: the user approved the plan with "Go ahead without asking": later steps don't ask (destructive ones still do). */
  trusted?: () => boolean;
  /** 0.36: whether the model thinks by itself, when the caller knows (tests); otherwise asked of the engine. */
  canThink?: boolean;
  /** 0.36: only read the conversation into the engine's memory (no reply): Chat does this while the user types. */
  warm?: boolean;
  /** 0.48: Work's coding mode: long turns (whole files fit in one call) and a check that the project really changed. */
  coding?: boolean;
  /** 0.51: the model's context size in tokens. Long jobs are compacted (compact.ts) to stay inside it. */
  contextTokens?: number;
  /** 0.51: told when the job was compacted (how many results shortened and turns folded). */
  onCompact?: (c: { shortened: number; folded: number; tokens: number }) => void;
  /** 0.51: asked when the model is about to finish; a note sends it back to work (up to twice). */
  finishCheck?: (steps: Step[], reply: string) => string | null;
  /** 0.51: a line added to the final reply (e.g. the book's real progress when the model claims more). */
  replyNote?: (steps: Step[], reply: string) => string | null;
}

export interface AgentDeps {
  llm: Omit<ChatOpts, 'model' | 'signal'>;
  registry: Registry;
  ctx: Omit<ToolCtx, 'progress' | 'signal'>;
  signal: AbortSignal;
  emit: (e: AgentEvent) => void;
  /** Saves the step (called on every change). */
  record: (s: Step, seq: number) => void;
  /** Waits for the user's Allow (true) or Deny (false); 'timeout' when an unattended run got no answer in time;
   *  { change } when they asked for changes to a plan (0.27). */
  approve: (s: Step) => Promise<Approval>;
  /** 0.27: keep a copy of these files before a step changes them (file checkpoints). */
  checkpoint?: (paths: string[], step: Step) => void;
  /** 0.50: coding mode checks its own work (checks.ts): after each change, and before it may finish. */
  checks?: {
    root: string;
    quick(files: string[]): Promise<string>;
    final(changed: string[], signal?: AbortSignal, progress?: (s: string) => void): Promise<CheckReport>;
  };
}

export type Approval = boolean | 'timeout' | { change: string };

/** 0.27: what the model reads when it tries to change something before the user said yes to a plan. */
export const PLAN_FIRST_NOTE = "(Lotus) The user wants to see your plan before you change anything. Call plan.set now with the steps you will take (3 to 8 short steps in plain words, no tool names) and wait for their answer. You may look at things (read files, search) first.";
/** 0.27: added to the system prompt when the plan comes first. */
export const PLAN_RULE = "\n\nBefore you change anything (save or edit files, add or move tasks, make images, start helper agents), show your plan with plan.set: 3 to 8 short steps in plain words about what each makes (for example: Record the voiceover), never tool names. Lotus shows it to the user and waits for their OK. Looking at things (reading files, searching) is fine before the plan. A question you can answer in words needs no plan.";
const PLAN_FREE = new Set(['plan.set', 'plan.check', 'ask.user']);
/** Calls that need the plan first: anything that changes something, and helpers (they act on their own). */
export const needsPlan = (tool: Pick<Tool, 'name' | 'risk'> | undefined) => !!tool && !PLAN_FREE.has(tool.name) && (tool.risk !== 'read' || tool.name === 'agent.delegate' || tool.name === 'agents.deploy');

export interface AgentOutcome {
  content: string; steps: Step[]; unverified: string[]; mode: 'native' | 'tags';
  /** 0.20.0: false when the model never gave a final answer (it ran out of steps, or wrote nothing), so
   *  the content is Lotus's own note about what went wrong. A run like that is not "Done". */
  finished: boolean;
  /** 0.50: a coding run's last checks (absent when none ran). A run whose checks fail is not "Done". */
  checks?: { ok: boolean; summary: string };
}

const RULES = `\n\nWhen the user asks you to do something one of your tools can do (files, tasks, images, memory, web, the computer, the browser), use the tool; don't describe how they could do it themselves. Never say you did something unless a tool call in this conversation did it and its result said so. If a tool fails or is denied, say so plainly.`;

const MAX_CALLS_PER_TURN = 6;
/** 0.16.5: web searches one run may make. The 0.16.0 test saw a model search 8 times for the Formula 1
 *  results and the Lisbon weather, run out of steps and never answer. After this many it is told to answer. */
export const MAX_SEARCHES = 5;
/** Asked when a run used up its tool steps without answering: one more turn, with no tools, to answer from what it found. */
export const FINAL_ANSWER_PROMPT = "(Lotus) You have used all your tool steps, so you can't call any more tools. Answer the user's request now, using only what the tool results above say. If something couldn't be found or done, say so plainly. Don't mention tools or steps.";
const NO_SOURCES_CLAIM = 'cite sources (none were found)';
/** 0.20.0: after this many web searches in a row fail, the run stops searching (the engines are refusing;
 *  more searches only make them refuse longer). The 0.19 review saw 8 failed searches in one agent. */
export const MAX_FAILED_SEARCHES = 2;

/** The reply when the model never answered: what went wrong, in plain words, from the steps' own results. */
export function unfinishedNote(steps: Step[], why: 'steps' | 'empty' = 'steps'): string {
  const failed = steps.filter((s) => s.status === 'error');
  const searches = steps.filter((s) => s.tool === 'web.search');
  const badSearches = searches.filter((s) => s.status === 'error');
  const lines = [why === 'steps' ? "I couldn't finish this: I ran out of steps before I had an answer." : "I couldn't finish this: the model stopped without writing an answer."];
  if (searches.length && badSearches.length === searches.length) {
    lines.push(`Web search didn't work: ${badSearches.length === 1 ? 'the search' : `all ${badSearches.length} searches`} failed (${badSearches[badSearches.length - 1].detail ?? 'no reason given'}).`);
  } else if (failed.length) {
    lines.push(`${failed.length} of ${steps.length} steps failed. The last error: ${failed[failed.length - 1].detail ?? 'no reason given'}.`);
  }
  lines.push('The steps above show what was done. You can try again, or ask for a smaller piece of the job.');
  return lines.join(' ');
}
/** How long an unattended run (a task, a routine) waits for Allow / Deny; interactive runs wait until answered or stopped. */
export const APPROVAL_WAIT_MS = { value: 15 * 60_000 };
/** A turn stops after this many tokens (thinking included) unless the user set a limit, so a model that
 *  rambles or loops can't hold the chat forever. */
const TURN_TOKENS = 4096;
/** 0.48: a coding turn may write a whole source file in one call (4096 cut big files off mid-way, and the
 *  file was saved broken). The engine still stops at the end of its context window. */
export const CODING_TURN_TOKENS = 16384;
/** 0.48: tools that change the project, for coding mode's "nothing changed yet" check. */
export const CHANGE_TOOLS = new Set(['files.write', 'files.edit', 'files.delete', 'files.move']);
/** 0.48: told once when a coding run is about to finish without having changed a single file (the
 *  0.46 coding bench's most common failure: the model explained the fix and stopped). */
export const NO_CHANGE_NOTE = "(Lotus check) You are about to finish, but no file in the project has changed yet. If the user asked for a fix, a change or something new, do it now: read the file, then change it with files.edit (or files.write for a whole file). Only if the request needed no change at all (a question), answer again in plain words.";
const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** 0.50: what the model reads when its work fails Lotus's checks as it tries to finish. */
export function checksFailedNote(r: CheckReport, round: number): string {
  return `(Lotus check) Before you finish, Lotus checked your work, and it is not right yet:\n${r.text}\n\nFix the code in the project's files (read the part that fails first), then finish with your summary. Don't change tests the user said not to change. (Check ${round} of ${MAX_CHECK_ROUNDS})`;
}
/** 0.50: after many changes without finishing, Lotus checks and says how it stands. */
export function midwayNote(r: CheckReport, changes: number): string {
  return r.ok
    ? `(Lotus check) After ${changes} changes Lotus checked the work: ${r.summary}. If the request is done, stop changing files and write your short summary now.`
    : `(Lotus check) After ${changes} changes Lotus checked the work, and this still fails:\n${r.text}`;
}
/** 0.50: added to the answer when the checks still fail after every round. */
export const checksStillFail = (r: CheckReport) => `\n\n**Lotus's checks still fail**, so this is not finished:\n${r.items.filter((i) => !i.ok).map((i) => `- ${i.name}: ${i.detail.split('\n')[0].slice(0, 200)}`).join('\n')}`;

export async function runAgent(req: AgentRequest, d: AgentDeps): Promise<AgentOutcome> {
  const steps: Step[] = [];
  let mode: 'native' | 'tags' = 'tags';
  let think = d.llm.think;
  let caps: string[] = [];
  // The built-in llama-server runs with --jinja, so it takes an OpenAI tool list (falls back to tags below).
  if (d.llm.backend === 'llamacpp' && d.llm.nativeTools && req.tools.length) mode = 'native';
  // llama.cpp can't tell Lotus whether a model reasons, and its templates reason by default: Think off
  // means no reasoning (seen: Gemma 4 12B reasoned 108-155 s on a one-line question and never answered).
  if (d.llm.backend === 'llamacpp' && d.llm.think === undefined) think = false;
  if (d.llm.backend === 'ollama' && req.tools.length) {
    caps = req.capabilities ?? (await ollamaCapabilities({ ...d.llm, model: req.model, signal: d.signal }));
    mode = caps.length === 0 || caps.includes('tools') ? 'native' : 'tags';
    // Thinking models answer tool requests without a long think first, and some (seen: an abliterated
    // qwen3 8B on an RTX 4060) think for minutes and never call the tool. Thinking mode stays on the Think button.
    if (caps.includes('thinking') && d.llm.think === undefined) think = false;
  }

  const messages: WireMsg[] = req.messages.map((m) => ({ ...m }));
  // 0.36 (critique #3): a model that thinks by itself does its own thinking at the chosen level; Lotus's own
  // analysis and review rounds are only for models that can't.
  const wantsThinking = thinkLevel(req.think) !== 'off';
  let canThink = req.canThink;
  if (canThink === undefined && wantsThinking) {
    if (d.llm.backend === 'ollama') {
      if (!caps.length) caps = req.capabilities ?? (await ollamaCapabilities({ ...d.llm, model: req.model, signal: d.signal }));
      canThink = caps.includes('thinking');
    } else {
      const url = d.llm.ready ? await d.llm.ready() : d.llm.url;
      canThink = await llamaThinks({ ...d.llm, url, model: req.model, signal: d.signal }, templateThinks);
    }
  }
  const plan = thinkPlan(req.think, !!canThink);
  if (plan.native) think = true;
  const thinking = plan.analyse > 0 || plan.reviews > 0;
  const reasoning = plan.native || (thinking && (caps.includes('thinking') || d.llm.backend === 'llamacpp')) ? true : think;
  /** Tokens one turn may use: the user's limit, or room for the model's own thinking and the answer. */
  const turnTokens = d.llm.numPredict ?? Math.max(plan.turnTokens ?? TURN_TOKENS, req.coding ? CODING_TURN_TOKENS : 0);
  /** Lotus's note for the newest user message (the system prompt stays as it is, so the engine keeps it read). */
  const noteOnLastUser = (note: string) => {
    for (let k = messages.length - 1; k >= 0; k--) {
      const m = messages[k];
      if (m.role === 'user') { messages[k] = { ...m, content: `${m.content}${note}` }; return; }
    }
    messages.push({ role: 'user', content: note.trim() });
  };
  if (plan.native && plan.hint && !req.warm) noteOnLastUser(`\n\n(${plan.hint})`);
  const aside = async (extra: WireMsg[], numPredict: number, temperature: number, title: string): Promise<string> => {
    d.emit({ kind: 'thinking', text: `\n\n### ${title}\n` });
    const r = await chatTurn({ ...d.llm, think: reasoning, effort: reasoning ? plan.effort : undefined, numPredict: plan.native ? Math.max(numPredict, turnTokens) : numPredict, temperature, model: req.model, signal: d.signal }, [...messages, ...extra], null, {
      token: (t) => d.emit({ kind: 'thinking', text: t }),
      thinking: (t) => d.emit({ kind: 'thinking', text: t }),
    });
    return parseTags(r.content).text.trim();
  };
  if (plan.analyse > 0 && !d.signal.aborted && !req.warm) {
    // STATE #5: Think mode used to skip the agent (no tools, no claim check). Now it analyses first, then acts.
    const analysis = await aside([{ role: 'user', content: analysePrompt(req.tools) }], plan.analyse, 0.3, 'Analysis');
    // 0.36: with the newest message, not in the system prompt (which the engine keeps read between messages).
    if (analysis) noteOnLastUser(`\n\n(Lotus) Your private analysis of this message (use it; don't show it to the user):\n<analysis>\n${analysis.slice(0, 6000)}\n</analysis>`);
  }
  const withInstructions = (m: 'native' | 'tags') => {
    const plan = req.planFirst && req.tools.some((t) => t.name === 'plan.set') ? PLAN_RULE : '';
    const extra = req.tools.length ? (m === 'tags' ? tagInstructions(req.tools) : '') + RULES + plan : '';
    if (messages[0]?.role === 'system') messages[0] = { ...messages[0], content: `${messages[0].content}${extra}` };
    else messages.unshift({ role: 'system', content: extra.trim() });
  };
  const baseSystem = messages[0]?.role === 'system' ? messages[0].content : null;
  withInstructions(mode);
  if (req.warm) {
    // 0.36: read the system prompt, the tools and the conversation into the engine's memory and stop after
    // one token, so the reply to the message the user is typing starts at once. Byte for byte the request a
    // real reply makes (same instructions, tools and thinking switch), or the engine couldn't reuse it.
    try { await chatTurn({ ...d.llm, think, effort: plan.native ? plan.effort : undefined, numPredict: 1, model: req.model, signal: d.signal }, messages, mode === 'native' ? wireTools(req.tools) : null, { token: () => undefined, thinking: () => undefined }); }
    catch (e) { if (!(e instanceof ToolsUnsupported)) throw e; }
    return { content: '', steps, unverified: [], mode, finished: true };
  }

  let shown = '';
  let nudged = false;
  let fixedText = false;
  let reviewsLeft = plan.reviews;
  let reviewed = reviewsLeft <= 0;
  let lastCall = '';
  let repeats = 0;
  let searches = 0;
  let failedSearches = 0;
  let searchDown = '';
  let sourcesNudged = false;
  let changeNudged = false;
  let finishNudges = 0;
  /** 0.50: files this coding run changed, and its checks. */
  const changed = new Set<string>();
  let dirty = false, sinceCheck = 0, checkRounds = 0, checkSeq = 0;
  let lastChecks: CheckReport | null = null;
  const runChecks = async (): Promise<CheckReport> => {
    const seq = steps.length;
    const step: Step = { id: `${req.runId}-check${++checkSeq}`, runId: req.runId, tool: 'project.check', label: 'Checking the work', args: { files: [...changed].length }, status: 'running', started: Date.now() };
    steps.push(step);
    const update = (p: Partial<Step>) => { Object.assign(step, p); d.record(step, seq); d.emit({ kind: 'step', step: { ...step } }); };
    update({ detail: 'Checking the changed files' });
    let r: CheckReport;
    try { r = await d.checks!.final([...changed], d.signal, (detail) => update({ detail })); }
    catch (e) { r = { ok: true, items: [], summary: `Checks couldn't run (${(e as Error).message})`, text: '' }; }
    update({ status: r.ok ? 'done' : 'error', detail: r.summary || 'Nothing to check', data: { checks: { ok: r.ok, items: r.items.map((i) => ({ name: i.name, ok: i.ok, skipped: !!i.skipped, detail: i.detail.slice(0, 1500) })) } }, finished: Date.now() });
    d.emit({ kind: 'checks', ok: r.ok, summary: r.summary });
    lastChecks = r; dirty = false; sinceCheck = 0;
    return r;
  };
  /** Web addresses that really came back from a tool (or that the user gave), for "no invented references". */
  const seen = new SeenSources();
  seen.add(urlsIn(req.messages.map((m) => m.content).join('\n')));
  /** Documents already sent back once for made-up links; the second try is saved cleaned. */
  const refused = new Set<string>();
  const maxTurns = req.maxTurns ?? 8;
  /** 0.27: plan before acting. planOk once the user said yes to a plan. */
  const gate = { planFirst: !!req.planFirst && req.tools.some((t) => t.name === 'plan.set'), planOk: false };

  for (let turn = 0; turn < maxTurns; turn++) {
    if (d.signal.aborted) break;
    const keep = shown;
    const sep = !shown.trim() ? '' : shown.endsWith('\n\n') ? '' : shown.endsWith('\n') ? '\n' : '\n\n';
    let firstToken = true;
    let filter = mode === 'tags' ? new TagFilter() : null;
    // Think mode, before the review: the answer is written into the reasoning drawer, not the chat, so
    // the review happens inside the reasoning and the chat ends when the answer appears (it used to
    // stream the answer, then keep "thinking" for a while to check it, and sometimes rewrite it).
    const hold = !reviewed;
    let held = '';
    const emitText = (t: string) => {
      const text = firstToken ? sep + t.replace(/^\s+/, '') : t;
      if (!text) return;
      firstToken = false;
      shown += text;
      d.emit({ kind: 'token', text });
    };
    const show = (t: string) => {
      if (!t) return;
      if (!hold) { emitText(t); return; }
      if (!held) d.emit({ kind: 'thinking', text: '\n\n### Draft answer\n' });
      held += t;
      d.emit({ kind: 'thinking', text: t });
    };
    /** Puts the held answer in the chat (all at once: it was already written in the reasoning). */
    const release = () => { const t = held; held = ''; if (t.trim()) emitText(t); };

    // 0.51: a long job keeps inside the model's memory: old results shortened, old turns folded into notes.
    if (req.contextTokens && turn > 0) {
      const toolRoom = mode === 'native' ? tokensOf(JSON.stringify(wireTools(req.tools))) : 0;
      const budget = Math.max(2000, Math.floor(req.contextTokens * 0.7) - toolRoom);
      const c = compact(messages, budget);
      if (c.changed) { messages.splice(0, messages.length, ...c.messages); req.onCompact?.(c); }
    }
    let result;
    try {
      result = await chatTurn({ ...d.llm, think, effort: plan.native ? plan.effort : undefined, numPredict: turnTokens, model: req.model, signal: d.signal }, messages, mode === 'native' ? wireTools(req.tools) : null, {
        token: (t) => show(filter ? filter.push(t) : t),
        thinking: (t) => d.emit({ kind: 'thinking', text: t }),
        // What was shown this turn was the model's thinking (`</think>` with no opening tag): take it back.
        retract: () => { d.emit({ kind: 'reset', keep: keep.length }); shown = keep; held = ''; firstToken = true; if (filter) filter = new TagFilter(); },
      });
    } catch (e) {
      if (e instanceof ToolsUnsupported && mode === 'native') {
        // The model can't take a tool list: use tags instead and redo this turn.
        mode = 'tags';
        if (baseSystem !== null) messages[0] = { role: 'system', content: baseSystem };
        withInstructions('tags');
        turn--;
        continue;
      }
      throw e;
    }
    if (filter) show(filter.end());
    if (result.tokensPerSec) d.emit({ kind: 'stats', tokensPerSec: result.tokensPerSec, durationMs: result.durationMs, promptTokens: result.promptTokens, evalTokens: result.evalTokens });

    let calls = mode === 'native' ? result.calls : parseTags(result.content).calls;
    let turnText = mode === 'native' ? result.content : parseTags(result.content).text;

    // Small models (seen: llama3.2 3B) sometimes write the call as text: {"name": "task_add", "parameters": {…}}.
    const asText = !calls.length ? textCall(turnText) : null;
    if (asText) {
      d.emit({ kind: 'reset', keep: keep.length });
      shown = keep;
      held = '';
      const known = req.tools.some((t) => t.name === fromWire(asText.name));
      if (known) { calls = [asText]; turnText = ''; }
      else if (!fixedText && turn < maxTurns - 1) {
        fixedText = true;
        messages.push({ role: 'assistant', content: result.content });
        messages.push({ role: 'user', content: asText.name ? `(Lotus check) There is no tool called ${asText.name}. Answer the user in plain words.` : '(Lotus check) Answer the user in plain words.' });
        continue;
      }
    }
    // The call inside other text: "Let me check.\n```json\n{"name": …}\n```" (Qwen 2.5 Coder 7B, 0.15.0 review).
    const inside = !calls.length && !asText ? callsInText(turnText, (n) => req.tools.some((t) => t.name === fromWire(n))) : null;
    if (inside) {
      d.emit({ kind: 'reset', keep: keep.length });
      shown = keep;
      held = '';
      calls = inside.calls.map((c) => ({ name: c.name, args: c.args }));
      turnText = '';
    }

    if (!calls.length) {
      // Final answer. Check its claims against the steps that really succeeded.
      const ok = steps.filter((s) => s.status === 'done');
      const missing = unbackedClaims(turnText, ok);
      // "…done, with a Reference List" when no search or page returned anything (0.16.0 Work test).
      const noSources = steps.length > 0 && seen.size === 0 && claimsSources(turnText);
      if (noSources && !sourcesNudged && turn < maxTurns - 1) {
        sourcesNudged = true;
        d.emit({ kind: 'reset', keep: keep.length });
        shown = keep;
        messages.push({ role: 'assistant', content: result.content });
        messages.push({ role: 'user', content: '(Lotus check) Your reply mentions references, sources or citations, but no web search or page in this work returned any sources. Answer again without claiming references, and say plainly that it was written without sources.' });
        continue;
      }
      if (req.coding && !changeNudged && turn < maxTurns - 1 && !steps.some((s) => s.status === 'done' && CHANGE_TOOLS.has(s.tool))) {
        changeNudged = true;
        d.emit({ kind: 'reset', keep: keep.length });
        shown = keep;
        messages.push({ role: 'assistant', content: result.content });
        messages.push({ role: 'user', content: NO_CHANGE_NOTE });
        continue;
      }
      const finishNote = req.finishCheck && finishNudges < 2 && turn < maxTurns - 1 && !d.signal.aborted ? req.finishCheck(steps, result.content) : null;
      if (finishNote) {
        finishNudges++;
        d.emit({ kind: 'reset', keep: keep.length });
        shown = keep;
        messages.push({ role: 'assistant', content: result.content });
        messages.push({ role: 'user', content: `(Lotus check) ${finishNote}` });
        continue;
      }
      // 0.50: check the work before it may finish; send it back (up to 3 times) while something fails.
      if (req.coding && d.checks && changed.size && !d.signal.aborted && (dirty || !lastChecks)) {
        const r = await runChecks();
        if (!r.ok && checkRounds < MAX_CHECK_ROUNDS && turn < maxTurns - 1 && !d.signal.aborted) {
          checkRounds++;
          d.emit({ kind: 'reset', keep: keep.length });
          shown = keep;
          held = '';
          messages.push({ role: 'assistant', content: result.content });
          messages.push({ role: 'user', content: checksFailedNote(r, checkRounds) });
          continue;
        }
      }
      if (missing.length && !nudged && turn < maxTurns - 1 && req.tools.length) {
        nudged = true;
        d.emit({ kind: 'reset', keep: keep.length });
        shown = keep;
        messages.push({ role: 'assistant', content: result.content });
        messages.push({ role: 'user', content: `(Lotus check) Your reply says you ${missing.map((c) => `did this: “${short(c.sentence, 90)}”`).join('; ')} — but ${missing.some((c) => c.count) ? 'the tool calls in this conversation did not do that much (count what the results say)' : 'no tool call in this conversation did it'}. If the user asked for it, call the tool now. Otherwise answer again without claiming it was done.` });
        continue;
      }
      if (!reviewed && !missing.length && turn < maxTurns - 1 && !d.signal.aborted) {
        // Think mode: review the answer against the request and what the steps really did (Max: up to twice).
        reviewsLeft--;
        reviewed = reviewsLeft <= 0;
        const review = await aside([{ role: 'assistant', content: result.content }, { role: 'user', content: reviewPrompt(stepsDigest(steps)) }], 900, 0.2, 'Review');
        if (review && !isNoIssues(review)) {
          d.emit({ kind: 'reset', keep: keep.length });
          shown = keep;
          held = '';
          messages.push({ role: 'assistant', content: result.content });
          messages.push({ role: 'user', content: reviewFix(review) });
          continue;
        }
      }
      release();
      const content = shown.trim();
      if (!content && steps.length && !d.signal.aborted) {
        const note = unfinishedNote(steps, 'empty');
        d.emit({ kind: 'token', text: note });
        return { content: note, steps, unverified: [], mode, finished: false };
      }
      const last = lastChecks as CheckReport | null;
      const failing = last && !last.ok ? last : null;
      if (failing) d.emit({ kind: 'token', text: checksStillFail(failing) });
      const extra = !d.signal.aborted ? req.replyNote?.(steps, content) ?? '' : '';
      if (extra) d.emit({ kind: 'token', text: `\n\n${extra}` });
      return { content: (failing ? content + checksStillFail(failing) : content) + (extra ? `\n\n${extra}` : ''), steps, unverified: [...missing.map(claimText), ...(noSources ? [NO_SOURCES_CLAIM] : [])], mode, finished: !failing, ...(last ? { checks: { ok: last.ok, summary: last.summary } } : {}) };
    }

    // Tool calls. Text written before them ("Let me look that up.") goes to the chat as it always did.
    release();
    if (mode === 'native') messages.push({ role: 'assistant', content: result.content, tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.args } })) });
    else messages.push({ role: 'assistant', content: result.content });

    const results: string[] = [];
    const images: Shot[] = [];
    for (const call of calls.slice(0, MAX_CALLS_PER_TURN)) {
      if (d.signal.aborted) break;
      const sig = `${call.name}:${JSON.stringify(call.args)}`;
      repeats = sig === lastCall ? repeats + 1 : 0;
      lastCall = sig;
      const tool = fromWire(call.name);
      let text: string;
      if (repeats >= 2) text = 'You already made this exact call twice. Stop calling it and answer with what you have.';
      else if (gate.planFirst && !gate.planOk && needsPlan(d.registry.get(call.name))) text = PLAN_FIRST_NOTE;
      else if (tool === 'web.search' && searchDown) {
        text = `Web search is not working right now (${searchDown}). Don't search again in this reply: answer with what you already know or found, and say plainly that you couldn't search the web.`;
      } else if (tool === 'web.search' && ++searches > MAX_SEARCHES) {
        text = `You have already searched ${MAX_SEARCHES} times. Don't search again: answer now with what the results above say, and say plainly what you couldn't find.`;
      } else {
        let args = call.args;
        let refusal: string | null = null;
        if (tool === 'artifact.write' && typeof args.content === 'string') {
          const file = String(args.filename ?? '');
          const check = checkReferences(file, args.content, seen);
          if (check.invented.length || check.refsWithoutSources) {
            const key = file.toLowerCase();
            if (!refused.has(key)) { refused.add(key); refusal = refusalText(check); }
            else args = { ...args, content: cleanReferences(file, args.content, check) };
          }
        }
        if (refusal) text = refusal;
        else {
          const before = steps.length;
          text = await runStep(call.name, args, req, d, steps, images, gate);
          const step = steps.length > before ? steps[steps.length - 1] : null;
          // 0.50: every change is checked at once (syntax, imports), and after many changes the whole work.
          if (req.coding && d.checks && step?.status === 'done' && CHANGE_TOOLS.has(step.tool) && !d.signal.aborted) {
            const paths = changedBy(step.tool, step.args, d.checks.root);
            paths.forEach((p) => changed.add(p));
            dirty = true;
            sinceCheck++;
            try { const q = await d.checks.quick(paths); if (q) text += `\n\n${q}`; } catch { /* a check never breaks the step */ }
            if (sinceCheck >= CHANGES_BEFORE_CHECK) text += `\n\n${midwayNote(await runChecks(), CHANGES_BEFORE_CHECK)}`;
          }
          if (step?.status === 'done') seen.add(sourcesOf(step, text));
          if (tool === 'web.search' && step) {
            failedSearches = step.status === 'error' ? failedSearches + 1 : 0;
            if (failedSearches >= MAX_FAILED_SEARCHES) {
              searchDown = step.detail ?? 'the search engines refused';
              text += `\n\n(Lotus) ${failedSearches} searches in a row failed, so web search is off for the rest of this reply. Answer with what you have and say plainly that the web search failed.`;
            }
          }
        }
      }
      if (mode === 'native') messages.push({ role: 'tool', tool_name: toWire(call.name), content: text });
      else results.push(`Tool result for ${call.name}:\n${text}`);
    }
    if (calls.length > MAX_CALLS_PER_TURN) {
      const note = `Only the first ${MAX_CALLS_PER_TURN} tool calls ran; ask for the rest in your next turn.`;
      if (mode === 'native') messages.push({ role: 'tool', tool_name: toWire(calls[MAX_CALLS_PER_TURN].name), content: note });
      else results.push(note);
    }
    if (mode === 'tags') messages.push({ role: 'user', content: results.join('\n\n') });
    // Screenshots (computer.screenshot, browser.screenshot) go to the model as images so a vision
    // model can see the screen. Only the newest is kept to save context.
    if (images.length) {
      const shot = images[images.length - 1];
      // 0.21: video.inspect brings its own note; a model that can't see gets told instead of a picture it would choke on.
      const blind = shot.note && (req.vision === false || (d.llm.backend === 'ollama' && caps.length > 0 && !caps.includes('vision')));
      if (blind) messages.push({ role: 'user', content: '(Lotus) The picture could not be shown: this model can\'t see images. Work from the text the tool returned, and tell the user that a chat model that reads images (for example Gemma 3 or Qwen 2.5 VL) would let you see the video.' });
      else messages.push({ role: 'user', content: shot.note ?? '(Lotus) The screenshot you asked for is attached. Coordinates you give to computer.click are pixels in this image.', images: [shot.b64] });
    }
  }

  // Out of turns without a final answer (0.16.0: "I stopped… without a final answer" after 8 searches):
  // one more turn without tools, so the model answers from what it found.
  let answeredAtEnd = false;
  if (steps.length && !d.signal.aborted) {
    const keep = shown;
    try {
      messages.push({ role: 'user', content: FINAL_ANSWER_PROMPT });
      const filter = mode === 'tags' ? new TagFilter() : null;
      let text = '';
      // No reasoning here: a long think could use up the turn's tokens and leave no answer again.
      const r = await chatTurn({ ...d.llm, think: false, numPredict: d.llm.numPredict ?? TURN_TOKENS, model: req.model, signal: d.signal }, messages, null, {
        token: (t) => { text += filter ? filter.push(t) : t; },
        thinking: (t) => d.emit({ kind: 'thinking', text: t }),
        retract: () => { text = ''; },
      });
      if (filter) text += filter.end();
      const parsed = mode === 'tags' ? parseTags(r.content).text : r.content;
      let answer = (text.trim() ? text : parsed).trim();
      // A model that still writes a tool call gets no say here.
      if (textCall(answer) || callsInText(answer, (n) => req.tools.some((t) => t.name === fromWire(n)))) answer = '';
      if (answer) {
        // Text from earlier turns ("Let me search again…") is replaced by the answer.
        d.emit({ kind: 'reset', keep: 0 });
        shown = answer;
        answeredAtEnd = true;
        d.emit({ kind: 'token', text: answer });
      }
    } catch {
      shown = keep; // no final answer after all: the note below says so
    }
  }

  const ok = steps.filter((s) => s.status === 'done');
  const answered = !!shown.trim() && (answeredAtEnd || !steps.length);
  // 0.50: out of steps: the work is checked once more, so the user knows where it stands.
  if (req.coding && d.checks && changed.size && dirty && !d.signal.aborted) await runChecks();
  const checks = lastChecks ? { checks: { ok: (lastChecks as CheckReport).ok, summary: (lastChecks as CheckReport).summary } } : {};
  if (!answered && steps.length && !d.signal.aborted) {
    const note = unfinishedNote(steps);
    // Text from earlier turns ("Let me search again…") is not an answer: the note replaces it.
    if (shown.trim()) d.emit({ kind: 'reset', keep: 0 });
    d.emit({ kind: 'token', text: note });
    return { content: note, steps, unverified: [], mode, finished: false, ...checks };
  }
  let content = shown.trim();
  const failing = lastChecks && !(lastChecks as CheckReport).ok ? lastChecks as CheckReport : null;
  if (failing && content) { d.emit({ kind: 'token', text: checksStillFail(failing) }); content += checksStillFail(failing); }
  return { content, steps, unverified: unbackedClaims(content, ok).map(claimText), mode, finished: answered && !failing, ...checks };
}

/** Web addresses a finished step really returned: search results and pages read, a helper's sources,
 *  and links in what a file or page said. A helper's own written answer doesn't count (it may be made up). */
export function sourcesOf(step: Step, text: string): string[] {
  const data = (step.data ?? {}) as { results?: { url?: string }[]; url?: string; sources?: { url?: string }[] };
  const fromData = [...(data.results ?? []), ...(data.sources ?? []), ...(data.url ? [{ url: data.url }] : [])].map((r) => String(r.url ?? '')).filter(Boolean);
  if (step.tool === 'agent.delegate' || step.tool === 'agents.deploy' || step.tool === 'artifact.write' || step.tool === 'artifact.read') return fromData;
  return [...fromData, ...urlsIn(text)];
}

/** One tool call: checks, approval, run, record. Returns the text the model reads. */
/** A picture a tool returned for the model to look at (screenshots, video frames). */
interface Shot { b64: string; note?: string }

async function runStep(name: string, rawArgs: Record<string, unknown>, req: AgentRequest, d: AgentDeps, steps: Step[], images: Shot[] = [], gate: { planFirst: boolean; planOk: boolean } = { planFirst: false, planOk: true }): Promise<string> {
  const tool = d.registry.get(name);
  const offered = tool && req.tools.some((t) => t.name === tool.name);
  if (!tool || !offered) {
    return `There is no tool called ${name} here. Tools you can use: ${req.tools.map((t) => t.name).join(', ') || 'none'}.`;
  }
  const seq = steps.length;
  const step: Step = { id: `${req.runId}-s${seq}`, runId: req.runId, tool: tool.name, label: tool.label, args: rawArgs, status: 'running', started: Date.now() };
  steps.push(step);
  const update = (p: Partial<Step>) => { Object.assign(step, p); d.record(step, seq); d.emit({ kind: 'step', step: { ...step } }); };

  const { args, error } = checkArgs(tool, rawArgs);
  step.args = Object.keys(args).length ? args : rawArgs;
  if (error) { update({ status: 'error', detail: error, finished: Date.now() }); return `Error: ${error} Fix the arguments and try again.`; }

  const verdict = decide(tool, args, req.trusted?.() ? 'auto' : req.approval, req.rules, req.allow?.() ?? []);
  if (verdict.decision === 'deny') {
    update({ status: 'denied', detail: `Blocked by your rule “${verdict.rule}”`, finished: Date.now() });
    return `The user's settings block this (${verdict.rule}). Don't try it again; tell the user it is blocked.`;
  }
  let harm: string | null = null;
  try { harm = tool.destructive ? tool.destructive(args, d.ctx) : null; } catch { harm = null; }
  // 0.27: with the plan first, a plan waits for the user's OK (or their changes) before anything happens.
  const planAsk = tool.name === 'plan.set' && gate.planFirst;
  const plan = planAsk ? (Array.isArray(args.steps) ? args.steps.map((x) => String(x).trim()).filter(Boolean).slice(0, 12) : []) : [];
  if (verdict.decision === 'ask' || harm || (planAsk && plan.length)) {
    const what = planAsk ? `Here is my plan (${plan.length} step${plan.length === 1 ? '' : 's'}). Shall I go ahead?` : tool.describe ? tool.describe(args) : `${tool.label}`;
    // A destructive call (emptying a file…) asks every time, so it offers no "Always allow".
    update({ status: 'waiting', ask: harm ? `${harm}. ${what}` : what, always: harm || planAsk ? undefined : alwaysRuleFor(tool.name, args) ?? undefined, ...(planAsk ? { data: { plan, planAsk: true } } : {}) });
    const allowed = await d.approve({ ...step });
    if (typeof allowed === 'object' && allowed) {
      const change = allowed.change.trim().slice(0, 1000);
      update({ status: 'denied', ask: undefined, always: undefined, detail: `You asked for changes: ${change.slice(0, 120)}`, finished: Date.now() });
      return `The user wants changes to the plan before you start: "${change}". Call plan.set again with a new plan that does what they said, and wait for their OK.`;
    }
    if (allowed === 'timeout') {
      update({ status: 'denied', ask: undefined, always: undefined, detail: `No answer within ${Math.round(APPROVAL_WAIT_MS.value / 60_000)} minutes, so Lotus didn't do it`, finished: Date.now() });
      return 'Nobody answered the permission request in time (the user may be away), so it was not done. Do not do it another way; say in your answer that it is waiting for their permission next time.';
    }
    if (!allowed) {
      update({ status: 'denied', ask: undefined, always: undefined, detail: d.signal.aborted ? 'Stopped' : planAsk ? 'You said no to this plan' : 'You said no', finished: Date.now() });
      if (planAsk) return "The user said no to this plan. Don't do any of it. Ask them what they would like instead (ask.user if you have it), or answer in words.";
      return 'The user denied this action. Do not do it another way; tell them it was not done.';
    }
    if (planAsk) gate.planOk = true;
    update({ status: 'running', ask: undefined, always: undefined });
  } else update({});

  // 0.27: a copy of every file this step is about to change, before it changes it.
  if (tool.touches && d.checkpoint) {
    try { const paths = tool.touches(args, d.ctx); if (paths.length) d.checkpoint(paths, { ...step }); } catch { /* a copy that can't be made never stops the step */ }
  }

  let r: ToolResult;
  try {
    r = await tool.run(args, { ...d.ctx, signal: d.signal, progress: (detail) => update({ detail }) });
  } catch (e) {
    const msg = (e as Error)?.name === 'AbortError' ? (d.signal.aborted ? 'Stopped by you' : 'Cut off: the request was cancelled before it finished (a timeout, or the engine restarted)') : (e as Error)?.message || String(e);
    update({ status: 'error', detail: msg, finished: Date.now() });
    return `Error: ${msg}`;
  }
  const { imageB64, imageNote, ...data } = (r.data ?? {}) as Record<string, unknown> & { imageB64?: string; imageNote?: string };
  if (typeof imageB64 === 'string' && imageB64) images.push({ b64: imageB64, note: typeof imageNote === 'string' ? imageNote : undefined });
  update({ status: r.ok ? 'done' : 'error', detail: r.summary, media: r.media, data: r.data ? data : undefined, finished: Date.now() });
  // 0.38 (critique #7): the user's OK on the plan is the go-ahead for all of it; asking "Shall I
  // proceed?" again a minute later made them approve twice.
  if (r.ok && planAsk) return `${r.text} The user approved this plan: start now, and don't ask again whether to start or go ahead (only ask if something new comes up that the plan didn't cover).`;
  return r.ok ? r.text : `Error: ${r.text}`;
}

/** A reply that is only a JSON tool call written as text (or an empty object). */
export function textCall(text: string): { name: string; args: Record<string, unknown> } | null {
  // Nemotron and Qwen-style templates sometimes leave the call as text (seen 15 Nov with nemotron-3-nano):
  //   <tool_call><function=files_read><parameter=path>notes.txt</parameter></function></tool_call>
  const fx = /<function=([A-Za-z0-9_.-]+)>([\s\S]*?)(?:<\/function>|$)/.exec(text);
  if (fx) {
    const args: Record<string, unknown> = {};
    for (const m of fx[2].matchAll(/<parameter=([A-Za-z0-9_]+)>\s*([\s\S]*?)\s*(?:<\/parameter>|(?=<parameter=)|$)/g)) {
      const raw = m[2];
      let v: unknown = raw;
      if (/^(?:-?\d+(?:\.\d+)?|true|false|null|[[{][\s\S]*[\]}])$/.test(raw)) { try { v = JSON.parse(raw); } catch { v = raw; } }
      args[m[1]] = v;
    }
    return { name: fx[1], args };
  }
  // <tool_call>{"name": …, "arguments": …}</tool_call> (Hermes/Qwen format written as text).
  const tc = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/.exec(text);
  if (tc && tc[1].trim().startsWith('{')) return textCall(tc[1]);
  const t = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (!t.startsWith('{') || !t.endsWith('}')) return null;
  let j: unknown;
  try { j = JSON.parse(t); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  if (!Object.keys(o).length) return { name: '', args: {} };
  const fn = (o.function && typeof o.function === 'object' ? o.function : o) as Record<string, unknown>;
  const name = typeof fn.name === 'string' ? fn.name : '';
  if (!name) return null;
  const raw = fn.parameters ?? fn.arguments ?? {};
  let args: unknown = raw;
  if (typeof raw === 'string') { try { args = JSON.parse(raw); } catch { args = {}; } }
  return { name, args: args && typeof args === 'object' ? (args as Record<string, unknown>) : {} };
}
