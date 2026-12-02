// 0.24: Thinking level (Off, Low, Medium, High, Max) replaces the on/off Think button in Chat and Work.
// DOM-free so the core's tests can import it (core/test/v024-think-levels.test.ts).
//
// What each level does is decided in one place, the core's `thinkPlan` (core/src/agent/think.ts).
// 0.36: a model that thinks by itself (Gemma 4, Qwen 3, gpt-oss, DeepSeek R1…) uses its own thinking, and
// the level sets how long it thinks (Max also checks the answer once). Models that can't think get Lotus's
// own rounds: Low/Medium think first, High checks the answer, Max checks it up to twice.

export type ThinkLevel = 'off' | 'low' | 'medium' | 'high' | 'max';

export const THINK_LEVELS: { id: ThinkLevel; label: string; hint: string }[] = [
  { id: 'off', label: 'Off', hint: 'Answers right away. Fastest.' },
  { id: 'low', label: 'Low', hint: 'Thinks briefly. Quick, good for everyday questions.' },
  { id: 'medium', label: 'Medium', hint: 'Thinks it through before answering. Good for maths, logic and plans.' },
  { id: 'high', label: 'High', hint: 'Thinks longer and checks its work. Slower, for tricky questions.' },
  { id: 'max', label: 'Max', hint: 'Thinks the longest, then checks the answer once more. Slowest, for hard problems.' },
];

const IDS = new Set<string>(THINK_LEVELS.map((l) => l.id));
export const isThinkLevel = (v: unknown): v is ThinkLevel => typeof v === 'string' && IDS.has(v);

/** A chat or work item's level. Before 0.24 it was on/off: on was what High does now. */
export function thinkLevelOf(x: { thinkLevel?: unknown; thinking?: boolean; think?: boolean } | null | undefined): ThinkLevel {
  if (isThinkLevel(x?.thinkLevel)) return x.thinkLevel;
  return x?.thinking || x?.think ? 'high' : 'off';
}

export const thinkLabel = (l: ThinkLevel) => THINK_LEVELS.find((x) => x.id === l)!.label;

/** The /think command: "/think" alone turns it on (High) or off; "/think low" picks a level. */
export function thinkFromCommand(arg: string, current: ThinkLevel): ThinkLevel | null {
  const a = arg.trim().toLowerCase();
  if (!a) return current === 'off' ? 'high' : 'off';
  if (a === 'on') return 'high';
  if (a === 'xhigh' || a === 'ultra' || a === 'maximum') return 'max';
  if (a === 'med') return 'medium';
  return isThinkLevel(a) ? a : null;
}

/**
 * 0.24: which passes a thinking level runs in src/chat/thinking.ts (the browser preview, or Chat with tools off). Low: a short
 * analysis, then the answer. Medium: a full analysis, then the answer. High: analyse, draft, check, final
 * (the old Think on). Max: the same with more room for the analysis and the check.
 */
export function passesFor(level: ThinkLevel): { analyse: number; check: boolean; review: number } {
  if (level === 'low') return { analyse: 500, check: false, review: 0 };
  if (level === 'medium') return { analyse: 1200, check: false, review: 0 };
  if (level === 'max') return { analyse: 2400, check: true, review: 1600 };
  return { analyse: 1200, check: true, review: 900 };
}
