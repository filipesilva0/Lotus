// 0.26: a notification when a long job ends (an agent run, a video export, a download, a Claude Code or
// Codex session). Quick things don't notify; neither does anything you are looking at in Lotus.

/** The parts of an island line (state.ts Activity) this needs; kept here so the core's tests stay DOM-free. */
export interface Activity { id: string; kind: 'image' | 'voice' | 'chat' | 'download' | 'research' | 'build'; label: string; progress?: number; done?: boolean; agent?: string; kicker?: string }

export type NotifyAfter = 0 | 1 | 3 | 10;

/** Worth a notification: it ran at least `afterMin` minutes (0 = off). */
export function shouldNotify(startedAt: number | undefined, doneAt: number, afterMin: NotifyAfter, lotusFocused: boolean): boolean {
  if (!afterMin || startedAt === undefined || lotusFocused) return false;
  return doneAt - startedAt >= afterMin * 60_000;
}

const mins = (ms: number) => { const m = Math.floor(ms / 60_000); return m < 1 ? 'under a minute' : m === 1 ? '1 minute' : `${m} minutes`; };

/** The notification: a title and one line. */
export function doneNotice(a: Pick<Activity, 'label' | 'kind' | 'kicker' | 'agent'>, tookMs: number): { title: string; body: string } {
  const who = a.agent ? a.agent : a.kicker ? a.kicker : { image: 'Images', voice: 'Voice', chat: 'Chat', download: 'Download', research: 'Research', build: 'Work' }[a.kind];
  const label = a.label.replace(/^(Working in|Working on)\s+/i, '');
  return { title: `${who} finished`, body: `${label} · took ${mins(tookMs)}` };
}

/**
 * Activities that just finished: `prev` running ids against the lines now. A line that went away while
 * running (a window closed, a session ended) counts as finished too, because the island only shows
 * running things and those that just finished.
 */
export function justFinished(prevRunning: Map<string, Activity>, now: Activity[]): Activity[] {
  const byId = new Map(now.map((a) => [a.id, a]));
  const out: Activity[] = [];
  for (const [id, before] of prevRunning) {
    const a = byId.get(id);
    if (a?.done) out.push(a);
    else if (!a && before.id.startsWith('cc-')) out.push({ ...before, done: true });
  }
  return out;
}
