import React, { useEffect, useState } from 'react';
import lotusArt from '../../assets/lotus-bloom.png';

/*
 * The start-up flower (0.45): the Lotus mark unfolds on the frosted window one petal at a time,
 * then settles into the user's own artwork.
 *
 * The petals are the five ovals of the real mark (traced from lotus-petals.png and checked against
 * it pixel by pixel), drawn with the same colours and the same "lighter where they overlap" mixing.
 * They exist only so each petal can move on its own: when the last one has opened, the real
 * picture fades in on top, so the flower that stays on screen is the user's art, unchanged.
 *
 * Kind to slow PCs: one small picture, only position and see-through amounts change (no blur, no
 * filters, no script per frame), and it runs on the browser's own animation clock.
 * Reduced motion (Windows "Show animations" off, macOS "Reduce motion"): no unfolding, the finished
 * flower simply fades in.
 */

/** Petal order, centre outwards: the top petal rises, then the pairs open left and right. */
export const BLOOM_PETALS = [
  { id: 'orange', color: '#F79125', cx: 64, cy: 64.13, rx: 21.87, ry: 44, tilt: 0 },
  { id: 'red', color: '#F73156', cx: 48.28, cy: 69.99, rx: 20.9, ry: 42.42, tilt: -30.2 },
  { id: 'yellow', color: '#F7C52E', cx: 79.72, cy: 69.99, rx: 20.9, ry: 42.42, tilt: 30.2 },
  { id: 'blue', color: '#1479ED', cx: 38.17, cy: 80.96, rx: 19.97, ry: 40.18, tilt: -58.6 },
  { id: 'green', color: '#4ECB65', cx: 89.83, cy: 80.96, rx: 19.97, ry: 40.18, tilt: 58.6 },
] as const;

/** Timings in milliseconds. Kept in one place so the start-up code knows when the bloom is done. */
export const BLOOM_TIMING = { firstDelay: 120, stagger: 210, petal: 640, settle: 360 } as const;

/** How long the whole bloom takes, from mount until the real artwork has fully faded in. */
export function bloomDuration(reducedMotion: boolean): number {
  if (reducedMotion) return 400;
  const { firstDelay, stagger, petal, settle } = BLOOM_TIMING;
  return firstDelay + stagger * (BLOOM_PETALS.length - 1) + petal + settle;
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
  const artDelay = reduced ? 0 : firstDelay + stagger * (BLOOM_PETALS.length - 1) + petal - 80;
  // Once the artwork fully covers them, the drawn petals are hidden, and if Lotus is still loading
  // the flower breathes slowly so the window never looks stuck.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSettled(true), artDelay + BLOOM_TIMING.settle + 40);
    return () => clearTimeout(t);
  }, [artDelay]);

  return (
    <div className={`lotus-bloom${reduced ? ' is-reduced' : ''}${settled && !reduced ? ' is-breathing' : ''}${leaving ? ' is-leaving' : ''}`} role="img" aria-label="Lotus is starting">
      <svg viewBox="0 0 128 128" className="lotus-bloom-petals" aria-hidden="true" style={{ visibility: settled ? 'hidden' : undefined }}>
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
                ['--lean' as string]: `${p.tilt * 0.08}deg`,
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
