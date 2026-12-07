import React, { useState } from 'react';
import lotusArt from '../../assets/lotus-bloom.png';

/*
 * The start-up flower (0.45): the Lotus mark unfolds on the frosted window one petal at a time,
 * then settles into the user's own artwork.
 *
 * The petals are the five ovals of the real mark (fitted to lotus-bloom.png, the sharp copy of the
 * artwork, so their edges land exactly on it), drawn with the same colours and the same "lighter where they overlap" mixing.
 * They exist only so each petal can move on its own: when the last one has opened, the real
 * picture fades in on top, so the flower that stays on screen is the user's art, unchanged.
 *
 * Kind to slow PCs: one small picture, only position and see-through amounts change (no blur, no
 * filters, no script per frame), and it runs on the browser's own animation clock.
 * Reduced motion (Windows "Show animations" off, macOS "Reduce motion"): no unfolding, the finished
 * flower simply fades in.
 *
 * Nothing is scaled once the flower is open (no breathing, no zoom on the way out): scaling a
 * finished picture makes it soft for a moment, so the end is only a fade.
 */

/** Petal order, centre outwards: the top petal rises, then the pairs open left and right. */
export const BLOOM_PETALS = [
  { id: 'orange', color: '#F69026', cx: 63.41, cy: 63.78, rx: 21.69, ry: 43.67, tilt: -1.0 },
  { id: 'red', color: '#F23458', cx: 47.93, cy: 69.7, rx: 20.95, ry: 42.14, tilt: -30.5 },
  { id: 'yellow', color: '#F2C42F', cx: 79.01, cy: 69.51, rx: 20.73, ry: 41.95, tilt: 30.1 },
  { id: 'blue', color: '#157AEF', cx: 38.38, cy: 80.46, rx: 20.07, ry: 40.47, tilt: -59.6 },
  { id: 'green', color: '#4FC965', cx: 88.77, cy: 80.51, rx: 19.85, ry: 39.93, tilt: 59.0 },
] as const;

/** Timings in milliseconds. Kept in one place so the start-up code knows when the bloom is done. */
export const BLOOM_TIMING = { firstDelay: 120, stagger: 220, petal: 700, settle: 520 } as const;

/** How long the whole bloom takes, from mount until the real artwork has fully faded in. */
export function bloomDuration(reducedMotion: boolean): number {
  if (reducedMotion) return 400;
  const { firstDelay, stagger, petal, settle } = BLOOM_TIMING;
  return firstDelay + stagger * (BLOOM_PETALS.length - 1) + petal + 40 + settle;
}

export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Where all petals meet: they fold up into a bud around this point and open from it. */
const BASE = { x: 64, y: 104 };

/**
 * `bloom` false: no unfolding, the finished flower fades in (used for later, slow launches; the
 * same as Reduce Motion). `leaving`: the flower fades out as the app takes its place.
 */
export const LotusBloom: React.FC<{ bloom?: boolean; leaving?: boolean }> = ({ bloom = true, leaving }) => {
  const [reduced] = useState(() => !bloom || prefersReducedMotion());
  const { firstDelay, stagger, petal } = BLOOM_TIMING;
  // The artwork fades in only once the last petal has completely stopped, so two flowers are
  // never on screen while one of them is still moving.
  const artDelay = reduced ? 0 : firstDelay + stagger * (BLOOM_PETALS.length - 1) + petal + 40;
  return (
    <div className={`lotus-bloom${reduced ? ' is-reduced' : ''}${leaving ? ' is-leaving' : ''}`} role="img" aria-label="Lotus is starting">
      <svg viewBox="0 0 128 128" className="lotus-bloom-petals" aria-hidden="true">
        <g style={{ isolation: 'isolate' }}>
          {BLOOM_PETALS.map((p, i) => (
            <g key={p.id} className="lotus-bloom-petal"
              style={{
                transformOrigin: `${BASE.x}px ${BASE.y}px`,
                // On the moving group itself: a moving group is mixed as a whole, so a blend mode on
                // the oval inside would only mix with nothing.
                mixBlendMode: 'screen',
                animationDelay: reduced ? '0ms' : `${firstDelay + i * stagger}ms`,
                // Folded: turned back to the middle, slim and short, like a closed bud.
                ['--fold' as string]: `${-p.tilt * 0.92}deg`,
              }}>
              <ellipse cx={p.cx} cy={p.cy} rx={p.rx} ry={p.ry} fill={p.color}
                transform={p.tilt ? `rotate(${p.tilt} ${p.cx} ${p.cy})` : undefined} />
            </g>
          ))}
        </g>
      </svg>
      <img src={lotusArt} alt="" draggable={false} className="lotus-bloom-art" style={{ animationDelay: `${artDelay}ms` }} />
    </div>
  );
};
