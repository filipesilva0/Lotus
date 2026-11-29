// Where a video is going (0.35): per-platform export presets and the safe areas of tall video.
// Shorts, Reels and TikTok draw their buttons, names and captions over the video, so words and faces
// there get covered. The editor's preview draws these areas as guides, and the export checks the
// length and the shape. The numbers are close approximations from the apps' layouts on phones in
// late 2026 (they move a little between phones and app versions), rounded to be on the safe side.
// Pure (tested in core/test/v035-video2.test.ts).

import type { Aspect, Project } from './project';

export type PlatformId = 'any' | 'youtube' | 'shorts' | 'tiktok' | 'reels' | 'instagram';

export interface Platform {
  id: PlatformId;
  label: string;
  aspect?: Aspect;
  /** The longest video it takes, seconds (none: no limit worth warning about). */
  maxSeconds?: number;
  /** Kept clear of buttons and overlays, as fractions of the frame from each edge. */
  safe?: { top: number; bottom: number; left: number; right: number };
  hint: string;
}

export const PLATFORMS: Platform[] = [
  { id: 'any', label: 'Anywhere', hint: 'No limits or guides.' },
  { id: 'youtube', label: 'YouTube', aspect: '16:9', hint: 'Wide 16:9, any length.' },
  { id: 'shorts', label: 'YouTube Shorts', aspect: '9:16', maxSeconds: 180, safe: { top: 0.1, bottom: 0.2, left: 0.06, right: 0.14 }, hint: 'Tall 9:16, up to 3 minutes. The title and buttons cover the bottom and the right.' },
  { id: 'tiktok', label: 'TikTok', aspect: '9:16', maxSeconds: 600, safe: { top: 0.12, bottom: 0.24, left: 0.06, right: 0.15 }, hint: 'Tall 9:16, up to 10 minutes. The caption and buttons cover the bottom and the right.' },
  { id: 'reels', label: 'Instagram Reels', aspect: '9:16', maxSeconds: 180, safe: { top: 0.13, bottom: 0.22, left: 0.06, right: 0.13 }, hint: 'Tall 9:16, up to 3 minutes. The caption and buttons cover the bottom and the right.' },
  { id: 'instagram', label: 'Instagram post', aspect: '4:5', maxSeconds: 3600, hint: 'Portrait 4:5 fills the most of the feed.' },
];

export const platformById = (id: string | undefined): Platform => PLATFORMS.find((p) => p.id === id) ?? PLATFORMS[0];

/** Things to fix before posting, in plain words (empty when it's fine). */
export function platformCheck(p: Pick<Project, 'aspect' | 'cues' | 'captionStyle'> & { platform?: string }, seconds: number): string[] {
  const pf = platformById(p.platform);
  const out: string[] = [];
  if (pf.aspect && p.aspect !== pf.aspect) out.push(`${pf.label} wants ${pf.aspect}; this video is ${p.aspect}.`);
  if (pf.maxSeconds && seconds > pf.maxSeconds) {
    const m = Math.floor(pf.maxSeconds / 60);
    out.push(`${pf.label} takes up to ${m ? `${m} minute${m === 1 ? '' : 's'}` : `${pf.maxSeconds} seconds`}; this video is ${Math.ceil(seconds)} seconds. Trim it, or cut it into Shorts.`);
  }
  // Clean and boxed captions sit at the very bottom, under the app's own caption and buttons.
  if (pf.safe && p.cues.length && (p.captionStyle === 'clean' || p.captionStyle === 'boxed')) out.push(`On ${pf.label} the bottom of the video is covered, so these captions would be hidden. Use the Bold or One word look.`);
  return out;
}

/** Where captions sit in the frame (fraction from the bottom) for a look and shape: kept inside the safe area. */
export function captionLift(look: Project['captionStyle'], tall: boolean, platform?: string): number {
  const safe = platformById(platform).safe;
  const base = look === 'bold' ? (tall ? 0.24 : 0.1) : 0.06;
  return safe && look !== 'big' ? Math.max(base, safe.bottom + 0.02) : base;
}
