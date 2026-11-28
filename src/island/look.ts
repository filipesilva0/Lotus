// The island's look. 0.25: always a floating pill, a few pixels below the top of the screen (never
// joined to the top edge any more, on a Mac too, where it sits just under the notch). Four colours:
//   auto   white in light mode, black in dark mode (matches Lotus)
//   black  always black
//   white  always white
//   glass  frosted glass, light or dark with Lotus. 0.25: on Windows the desktop behind the island is
//          really blurred (Acrylic, cut to the pill's shape by the app shell: src-tauri/src/island.rs,
//          `island_shape`); the tint here is lighter then, so the blur shows through. Elsewhere (and if
//          Windows says no) the frost is drawn: a tinted see-through fill, a sheen, grain, a bright edge.
// The accent is the app's one accent (--color-accent-vibrant); Petal keeps its own pink face.
// Pure (no DOM), so core tests can check it.

export type IslandSurface = 'auto' | 'black' | 'white' | 'glass';

export interface IslandLook {
  dark: boolean;
  /** 0.25: always true (kept so older callers read the same). */
  floating: true;
  glass: boolean;
  vars: Record<string, string>;
}

/**
 * Space around the island for its shadow, in px (inside the transparent window). 0.25: `top` is the
 * gap between the top of the screen and the pill, so it never touches the edge.
 */
export const FLOAT_GAP = { top: 10, side: 26, bottom: 34 };
const FLOAT_SHADOW = '0 0 0 1px rgba(0,0,0,0.06), 0 8px 22px rgba(15,23,42,0.16), 0 1px 4px rgba(15,23,42,0.08)';
/** On a Mac the pill floats just below the menu bar and notch. */
export const MAC_TOP = 38;

/**
 * Corner radius for an island `h` px tall: a true pill (half the height) up to 32 px, so the slim and
 * peek states are pill-shaped and the tall menu keeps very round corners without cutting its content.
 */
export const pillRadius = (h: number) => Math.max(14, Math.min(h / 2, 32));

/** Fine grain for the frosted glass (an SVG noise tile). */
const GRAIN = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .5 0 0 0 0 .5 0 0 0 0 .5 0 0 0 .07 0'/%3E%3C/filter%3E%3Crect width='120' height='120' filter='url(%23n)'/%3E%3C/svg%3E\")";

export function islandLook(appDark: boolean, surface: IslandSurface, _mac = false, realBlur = false): IslandLook {
  if (surface === 'glass') return glassLook(appDark, realBlur);
  const dark = surface === 'black' || (surface === 'auto' && appDark);
  if (dark) {
    return {
      dark: true, floating: true, glass: false,
      vars: {
        '--is-bg': '#000',
        '--is-ink': '#000',
        '--is-raised': 'rgba(255,255,255,0.09)',
        '--is-raised-hover': 'rgba(255,255,255,0.16)',
        '--is-card': 'rgba(255,255,255,0.06)',
        '--is-text': 'rgba(255,255,255,0.95)',
        // ≥ 7:1 on black.
        '--is-muted': 'rgba(235,235,245,0.64)',
        '--is-hair': 'rgba(255,255,255,0.10)',
        '--is-track': 'rgba(255,255,255,0.18)',
        '--is-warn': '#fcd34d',
        '--is-focus': 'rgba(255,255,255,0.65)',
        // A faint light edge so the black pill reads on a dark desktop, and a soft shadow on a light one.
        '--is-shadow': 'inset 0 0 0 1px rgba(255,255,255,0.10), 0 8px 22px rgba(0,0,0,0.28), 0 1px 4px rgba(0,0,0,0.18)',
      },
    };
  }
  return {
    dark: false, floating: true, glass: false,
    vars: {
      '--is-bg': '#ffffff',
      '--is-ink': '#ffffff',
      '--is-raised': 'rgba(0,0,0,0.05)',
      '--is-raised-hover': 'rgba(0,0,0,0.09)',
      '--is-card': 'rgba(0,0,0,0.035)',
      '--is-text': 'rgba(0,0,0,0.88)',
      // ≥ 4.5:1 on white and on the card fill.
      '--is-muted': 'rgba(60,60,67,0.80)',
      '--is-hair': 'rgba(0,0,0,0.08)',
      '--is-track': 'rgba(0,0,0,0.10)',
      '--is-warn': '#b45309',
      '--is-focus': 'rgba(0,0,0,0.55)',
      '--is-shadow': FLOAT_SHADOW,
    },
  };
}

/** `--is-ink`: a solid colour for text on a --is-text fill (--is-bg can be layered). */
/**
 * Frosted glass. Drawn frost: fills ≈ 80 % opaque so text reads over a busy desktop. Real blur (0.25,
 * Windows): the desktop behind is already blurred, so the tint drops to ≈ 55 % and the blur shows.
 */
function glassLook(dark: boolean, real: boolean): IslandLook {
  if (dark) {
    return {
      dark: true, floating: true, glass: true,
      vars: {
        '--is-bg': `${GRAIN}, linear-gradient(180deg, rgba(255,255,255,0.10), rgba(255,255,255,0.02) 45%, rgba(255,255,255,0) 100%), rgba(22,22,28,${real ? 0.55 : 0.80})`,
        '--is-ink': '#16161c',
        '--is-raised': 'rgba(255,255,255,0.11)',
        '--is-raised-hover': 'rgba(255,255,255,0.18)',
        '--is-card': 'rgba(255,255,255,0.07)',
        '--is-text': 'rgba(255,255,255,0.96)',
        '--is-muted': 'rgba(235,235,245,0.70)',
        '--is-hair': 'rgba(255,255,255,0.14)',
        '--is-track': 'rgba(255,255,255,0.20)',
        '--is-warn': '#fcd34d',
        '--is-focus': 'rgba(255,255,255,0.70)',
        '--is-shadow': 'inset 0 0 0 1px rgba(255,255,255,0.14), inset 0 1px 0 rgba(255,255,255,0.16), 0 8px 22px rgba(0,0,0,0.30), 0 1px 4px rgba(0,0,0,0.20)',
      },
    };
  }
  return {
    dark: false, floating: true, glass: true,
    vars: {
      '--is-bg': `${GRAIN}, linear-gradient(180deg, rgba(255,255,255,0.55), rgba(255,255,255,0.15) 50%, rgba(255,255,255,0.05) 100%), rgba(246,246,250,${real ? 0.52 : 0.78})`,
      '--is-ink': '#ffffff',
      '--is-raised': 'rgba(0,0,0,0.06)',
      '--is-raised-hover': 'rgba(0,0,0,0.10)',
      '--is-card': 'rgba(255,255,255,0.45)',
      '--is-text': 'rgba(0,0,0,0.90)',
      '--is-muted': 'rgba(40,40,48,0.80)',
      '--is-hair': 'rgba(0,0,0,0.08)',
      '--is-track': 'rgba(0,0,0,0.12)',
      '--is-warn': '#a14a06',
      '--is-focus': 'rgba(0,0,0,0.55)',
      '--is-shadow': 'inset 0 0 0 1px rgba(255,255,255,0.65), 0 0 0 1px rgba(0,0,0,0.07), 0 8px 22px rgba(15,23,42,0.18), 0 1px 4px rgba(15,23,42,0.08)',
    },
  };
}
