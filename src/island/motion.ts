// How the island moves and how much it says (0.24.3), after Apple's Live Activities / Dynamic Island
// guidance: glanceable essentials only (a leading glyph and one short trailing value when slim, one
// line when it peeks), margins concentric with the pill's round ends, medium-or-heavier text, and
// animations that keep the elements and morph between sizes rather than popping in.
// Pure, so core tests can check it.

/**
 * A spring (damping 0.8, a 1.5 % overshoot, settled in 0.5 s) as a CSS easing curve. Quick enough not
 * to feel sluggish, soft enough not to feel like a pop.
 */
export const SPRING = 'linear(0, 0.027, 0.095, 0.188, 0.291, 0.396, 0.498, 0.592, 0.676, 0.749, 0.81, 0.861, 0.903, 0.935, 0.961, 0.98, 0.993, 1.003, 1.009, 1.013, 1.015, 1.015, 1.015, 1.014, 1.012, 1.011, 1.009, 1.008, 1.006, 1.005, 1)';
/** Folding away: quick out, soft landing, no bounce. */
export const FOLD = 'cubic-bezier(.32,.72,0,1)';
export const OPEN_MS = 500;
export const CLOSE_MS = 300;
/** The content comes in a moment after the pill starts to grow, and leaves before it folds. */
export const CONTENT_IN_DELAY_MS = 90;
export const CONTENT_IN_MS = 280;
export const CONTENT_OUT_MS = 120;

/** Margin that keeps a round thing of size `inner` concentric with a pill `outer` tall. */
export const concentric = (outer: number, inner: number) => Math.max(0, Math.round((outer - inner) / 2));

/** A corner radius for something inside the pill, `inset` from its edge, concentric with it. */
export const innerRadius = (outerRadius: number, inset: number) => Math.max(6, outerRadius - inset);

/**
 * One glanceable line: at most `max` characters, cut at a word, with "…". Quotes around a long
 * prompt go ("Generating “red fox in snow…”" reads worse than "Generating red fox in snow…").
 */
export function brief(text: string, max = 30): string {
  const t = text.replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut).replace(/[\s,.;:–-]+$/, '')}…`;
}
