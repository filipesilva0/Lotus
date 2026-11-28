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
}

const PLANS: Record<ThinkLevel, ThinkPlan> = {
  off: { analyse: 0, reviews: 0 },
  low: { analyse: 500, reviews: 0, effort: 'low' },
  medium: { analyse: 1200, reviews: 0, effort: 'medium' },
  high: { analyse: 1200, reviews: 1, effort: 'high' },
  max: { analyse: 2400, reviews: 2, effort: 'high' },
};

export function thinkLevel(v: unknown): ThinkLevel {
  if (v === true) return 'high';
  return typeof v === 'string' && v in PLANS ? (v as ThinkLevel) : 'off';
}

/**
 * What a level does. Every level keeps the tool turns plain (no reasoning): a small model on a small card
 * could think for minutes before a tool call. Higher levels add a longer thinking turn first and checks of
 * the answer after, so they cost time but no extra memory, on any computer.
 */
export const thinkPlan = (v: unknown): ThinkPlan => PLANS[thinkLevel(v)];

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
