// 0.28.0 Context window control: the sizes people can pick, and a plain warning when one won't fit.
// Lotus picks the size by itself unless told otherwise (Auto); this is for choosing it by hand.
// Pure: the numbers come from the core's chat_fit (core/src/engines/chatFit.ts). Tested in core/test/v028-models.test.ts.

/** The sizes on the slider, in tokens (a token is about three quarters of a word). */
export const CONTEXT_STOPS = [4096, 8192, 16384, 32768, 65536, 131072];

/** The nearest stop to any number (old settings had free numbers like 4096 or 10000). */
export const nearestStop = (n: number) => CONTEXT_STOPS.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a), CONTEXT_STOPS[0]);

/** "16K", and roughly how many words that is. */
export function contextWords(ctx: number): string {
  const words = Math.round((ctx * 0.75) / 1000) * 1000;
  return `${Math.round(ctx / 1024)}K tokens, about ${words.toLocaleString('en-US')} words`;
}

export interface FitNumbers { fits: boolean; budgetMb: number | null; baseMb: number; kvPerToken: number; measured: boolean }

export type ContextVerdict = { level: 'ok' | 'tight' | 'no' | 'unknown'; needMb: number; budgetMb: number | null; text: string };

/** Will this many tokens fit next to the model in the memory free for it? */
export function contextVerdict(fit: FitNumbers | null | undefined, ctx: number): ContextVerdict {
  if (!fit || !fit.measured || fit.budgetMb === null) return { level: 'unknown', needMb: 0, budgetMb: null, text: 'Lotus can’t measure this computer’s video memory, so it can’t say whether this fits. If replies get very slow, pick a smaller size.' };
  const needMb = Math.round(fit.baseMb + (fit.kvPerToken * ctx * 1.05) / (1024 * 1024));
  const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;
  if (needMb > fit.budgetMb) return { level: 'no', needMb, budgetMb: fit.budgetMb, text: `Won’t fit: the model and this much memory need about ${gb(needMb)}, and ${gb(fit.budgetMb)} is free. Part of it will run on the processor, so replies get much slower.` };
  if (needMb > fit.budgetMb * 0.9) return { level: 'tight', needMb, budgetMb: fit.budgetMb, text: `Just fits: about ${gb(needMb)} of ${gb(fit.budgetMb)} free. Opening a game or another AI app may slow replies down.` };
  return { level: 'ok', needMb, budgetMb: fit.budgetMb, text: `Fits: about ${gb(needMb)} of ${gb(fit.budgetMb)} free.` };
}
