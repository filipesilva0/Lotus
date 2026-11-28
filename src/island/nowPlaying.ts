// 0.26: Now playing details: where the song is, and which players are calls (music pauses for them).

const mmss = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** "1:23" of "3:45" and how far along (0..1); null when the player doesn't say (radio, some browsers). */
export function songProgress(positionMs: number | null | undefined, lengthMs: number | null | undefined): { at: string; length: string; part: number } | null {
  if (positionMs == null || !lengthMs || lengthMs < 1000 || lengthMs > 6 * 3600_000) return null;
  const at = Math.min(Math.max(0, positionMs), lengthMs);
  return { at: mmss(at), length: mmss(lengthMs), part: at / lengthMs };
}

/**
 * Music pauses while Lotus listens or talks and (0.26) while another app's call is on (Zoom, Teams,
 * Discord…), and plays again after. Only music Lotus paused is resumed.
 */
export const shouldPauseMusic = (s: { voice: boolean; lotusCall: boolean; otherCall: boolean }) => s.voice || s.lotusCall || s.otherCall;
