// Think mode on the agent (pure, tested). Chat's brain button used to run a tool-less 4-pass pipeline
// (src/chat/thinking.ts), so a "thinking" reply could neither use tools nor be checked against them.
// Now the agent does: one analysis turn without tools → the normal tool loop → one review of the
// final answer against the steps that really ran → (if the review finds problems) one more go.

import type { Step, Tool } from './types';

/** 0.24: Chat's and Work's thinking level (src/chat/thinkLevel.ts). `true` is what Think on meant before 0.24. */
export type ThinkLevel = 'off' | 'low' | 'medium' | 'high' | 'max';

export interface ThinkPlan {
  /** Tokens for the thinking turn before acting; 0 skips it. */
  analyse: number;
  /** How many times the answer is checked before it is shown (0 = never). */
  reviews: number;
  /** Reasoning depth asked of models that take one (gpt-oss, Inkling); others just think or don't. */
  effort?: 'low' | 'medium' | 'high';
  /** 0.36: the model thinks by itself (its own reasoning, every turn); Lotus adds no thinking turns. */
  native?: boolean;
  /** 0.36, native: tokens one turn may use, thinking included (the answer still needs room after it). */
  turnTokens?: number;
  /** 0.36, native: a word on how long to think, for models that take no effort setting (Gemma, Qwen). */
  hint?: string;
}

/** Models that can't think by themselves: Lotus's own thinking turn first, and checks of the answer after. */
const PLANS: Record<ThinkLevel, ThinkPlan> = {
  off: { analyse: 0, reviews: 0 },
  low: { analyse: 500, reviews: 0, effort: 'low' },
  medium: { analyse: 1200, reviews: 0, effort: 'medium' },
  high: { analyse: 1200, reviews: 1, effort: 'high' },
  max: { analyse: 2400, reviews: 2, effort: 'high' },
};

/**
 * 0.36 (critique #3): models that think by themselves (Gemma 4, Qwen 3, gpt-oss, DeepSeek R1…). Their own
 * reasoning is faster and more accurate than Lotus's extra rounds: Medium used to take 55 s and answer 22
 * where the model alone took 10 s and answered 19. The level sets how long the model thinks; only Max adds
 * one check of the answer.
 */
const NATIVE: Record<Exclude<ThinkLevel, 'off'>, ThinkPlan> = {
  low: { analyse: 0, reviews: 0, effort: 'low', native: true, turnTokens: 6144, hint: 'Think briefly: a few short steps, then answer.' },
  medium: { analyse: 0, reviews: 0, effort: 'medium', native: true, turnTokens: 10240 },
  high: { analyse: 0, reviews: 0, effort: 'high', native: true, turnTokens: 16384, hint: 'Think carefully and step by step, and check your result before you answer.' },
  max: { analyse: 0, reviews: 1, effort: 'high', native: true, turnTokens: 24576, hint: 'Think as carefully as you can, step by step. Check every number and claim before you answer.' },
};

export function thinkLevel(v: unknown): ThinkLevel {
  if (v === true) return 'high';
  return typeof v === 'string' && v in PLANS ? (v as ThinkLevel) : 'off';
}

/**
 * What a level does. `native`: the model can think by itself, so the level sets its own thinking. Otherwise
 * the tool turns stay plain and higher levels add a thinking turn first and checks of the answer after, so
 * they cost time but no extra memory, on any computer.
 */
export const thinkPlan = (v: unknown, native = false): ThinkPlan => {
  const l = thinkLevel(v);
  return native && l !== 'off' ? NATIVE[l] : PLANS[l];
};

/** 0.36: a chat template that has a thinking switch or thinking tags (llama-server's /props chat_template). */
export const templateThinks = (template: string) => /enable_thinking|reasoning_content|reasoning_effort|<think>|<\|think\|>|<\|channel\|>analysis|\bthinking\b/i.test(template);

export function analysePrompt(tools: Pick<Tool, 'name' | 'label'>[]): string {
  const list = tools.length ? `\nTools you will be able to use next: ${tools.map((t) => `${t.name} (${t.label.toLowerCase()})`).join(', ')}.` : '';
  return `Before answering, analyse the user's latest message carefully. Do NOT answer it yet and do NOT call tools yet.
Write, briefly and concretely:
1. What exactly is being asked or should be done (including implied parts).
2. Which steps need a tool, which tool, and in what order. Anything that needs no tool.
3. Facts, numbers or definitions the answer depends on; mark anything you are unsure of as UNSURE.
4. Likely traps: ambiguity, edge cases, things that must not be changed or deleted.
5. An outline of the final answer.${list}`;
}

/** One line per step, so the review can check the answer against what really happened. */
export function stepsDigest(steps: Pick<Step, 'tool' | 'status' | 'detail'>[]): string {
  if (!steps.length) return 'No tool steps ran in this conversation turn.';
  return steps.map((s) => `- ${s.tool}: ${s.status}${s.detail ? ` — ${s.detail.slice(0, 160)}` : ''}`).join('\n');
}

export function reviewPrompt(digest: string): string {
  return `Review your answer above as a strict expert reviewer, against the user's request and these tool steps (what really happened):
${digest}
List every concrete problem: parts of the request not done or not answered, claims of actions that no successful step backs, wrong numbers or facts, unclear or padded wording. Say how to fix each.
If the answer is already correct and complete, reply with exactly: NO ISSUES`;
}

export const isNoIssues = (review: string) => /^\s*\**\s*NO ISSUES\b/i.test(review) || review.trim().length < 3;

export function reviewFix(review: string): string {
  return `(Lotus check) A review of your answer found:\n${review.slice(0, 3000)}\nFix it: if something the user asked for wasn't done, call the tool now. Then write the whole answer again (the answer only; don't mention the review).`;
}
