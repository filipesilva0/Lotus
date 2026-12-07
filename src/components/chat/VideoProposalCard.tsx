import React, { useState } from 'react';
import { Check, Clapperboard, X } from 'lucide-react';
import { Btn } from '../common/ui';
import type { VideoProposal } from '../../chat/videoProposal';

const SHAPE: Record<string, string> = { '16:9': 'Wide 16:9', '9:16': 'Tall 9:16', '1:1': 'Square 1:1' };

/**
 * A video the chat model planned (0.43): the scenes and the choices, and Yes / No. Yes opens the Video
 * page with this plan in a new video and starts making it there; nothing is made before the click.
 */
export const VideoProposalCard: React.FC<{
  proposal: VideoProposal | null;
  problem: string | null;
  decision?: { status: 'yes' | 'no' };
  /** False while a reply streams or after the user answered. */
  enabled: boolean;
  onDecide: (yes: boolean) => void;
}> = ({ proposal: p, problem, decision, enabled, onDecide }) => {
  const [all, setAll] = useState(false);
  const chips = p ? [
    p.kind === 'film' ? 'Filmed by AI' : 'A picture per scene', `About ${p.seconds} s`, SHAPE[p.shape], `${p.scenes.length || 'Auto'} scene${p.scenes.length === 1 ? '' : 's'}`,
    p.voice ? `Voice: ${p.voice}` : 'Lotus picks the voice', p.kind === 'film' && p.quality === 'draft' ? 'Quick draft' : null,
  ].filter(Boolean) as string[] : [];
  const scenes = p ? (all ? p.scenes : p.scenes.slice(0, 4)) : [];
  return (
    <div role="group" aria-label="Make a video" className="mt-2 w-[min(560px,100%)] rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)] px-3.5 py-3 space-y-2.5">
      <div className="flex items-start gap-2.5">
        <span className="w-7 h-7 rounded-[8px] shrink-0 inline-flex items-center justify-center bg-[var(--color-accent-pastel)] text-[var(--color-accent-vibrant)]" aria-hidden="true">
          <Clapperboard className="w-3.5 h-3.5" />
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-[13px] font-semibold text-[var(--color-text-main)]">{p ? `Make “${p.title}” in Video now?` : 'Lotus can’t make this video'}</p>
          {p?.about && <p className="mt-0.5 text-[12px] leading-snug text-[var(--color-text-muted)] line-clamp-3" title={p.about}>{p.about}</p>}
          {!p && <p className="mt-0.5 text-[12px] leading-snug text-[var(--color-text-muted)]">{problem}</p>}
        </div>
      </div>
      {p && (
        <div className="flex flex-wrap gap-1">
          {chips.map((c) => <span key={c} className="h-6 px-2 inline-flex items-center rounded-[6px] bg-[var(--hover)] text-[12px] max-w-[220px] truncate">{c}</span>)}
        </div>
      )}
      {scenes.length > 0 && (
        <ol className="space-y-1" aria-label="Scenes">
          {scenes.map((s, i) => (
            <li key={i} className="flex gap-2 text-[12px] leading-snug">
              <span className="w-5 shrink-0 text-right tabular-nums text-[var(--color-text-muted)]">{i + 1}</span>
              <span className="min-w-0">{s.say ? <span>“{s.say}”</span> : <span className="text-[var(--color-text-muted)]">No words</span>}
                {s.show && <span className="block text-[var(--color-text-muted)]">{s.show}</span>}</span>
            </li>
          ))}
          {p!.scenes.length > 4 && (
            <li><button type="button" onClick={() => setAll((x) => !x)} className="ml-7 text-[12px] text-[var(--color-accent-vibrant)] hover:underline">{all ? 'Show fewer' : `Show all ${p!.scenes.length} scenes`}</button></li>
          )}
        </ol>
      )}
      {p?.why && <p className="text-[12px] leading-snug text-[var(--color-text-main)]">{p.why}</p>}
      {p && (decision
        ? <p className="text-[12px] text-[var(--color-text-muted)] inline-flex items-center gap-1.5">{decision.status === 'yes' ? <><Check className="w-3.5 h-3.5" aria-hidden="true" />Opened on the Video page with this plan.</> : <><X className="w-3.5 h-3.5" aria-hidden="true" />Not made.</>}</p>
        : (
          <div className="flex flex-wrap items-center gap-2">
            <Btn size="sm" variant="primary" disabled={!enabled} icon={<Check className="w-3 h-3" />} onClick={() => onDecide(true)}>Yes, Make It</Btn>
            <Btn size="sm" disabled={!enabled} onClick={() => onDecide(false)}>No</Btn>
            <span className="text-[11px] text-[var(--color-text-muted)]">Or tell me what to change.</span>
          </div>
        ))}
    </div>
  );
};
