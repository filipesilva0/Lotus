import { ScrollFade } from '../common/PromptBox';
// 0.29.0 Two chats side by side: one typing box, two conversations, each with its own model. Each side
// remembers only its own replies, so the two conversations can go different ways.
import React, { useEffect, useRef } from 'react';
import { Clock, Cloud, Columns2, Loader2, MessageSquare, Monitor, User } from 'lucide-react';
import type { ChatSession } from '../../types/lotus';
import type { CompareTarget } from '../../chat/compare';
import { laneRows } from '../../chat/compare';
import { MarkdownLite } from '../../lib/markdownLite';
import { Btn, Empty, cx } from '../common/ui';

const Side: React.FC<{ t: CompareTarget | null; label: string; onContinue: () => void; canContinue: boolean }> = ({ t, label, onContinue, canContinue }) => (
  <div className="min-w-0 flex items-center gap-2 px-3 py-2 rounded-[10px] bg-[var(--color-bg-sidebar)] shadow-[0_0_0_0.5px_var(--sep)]">
    <span className="min-w-0 flex-1">
      <span className="block text-[13px] font-semibold truncate">{t?.label ?? label}</span>
      {t ? (
        <span className={cx('flex items-center gap-1 text-[12px]', t.remote ? 'text-[var(--c-orange)]' : 'text-[var(--color-text-muted)]')}>
          {t.remote ? <Cloud className="w-3 h-3" aria-hidden="true" /> : <Monitor className="w-3 h-3" aria-hidden="true" />}{t.where}
        </span>
      ) : <span className="block text-[12px] text-[var(--c-red)]">This preset or model is gone. Start a new side-by-side chat.</span>}
    </span>
    <Btn size="sm" variant="ghost" icon={<MessageSquare className="w-3.5 h-3.5" />} disabled={!canContinue || !t} onClick={onContinue}>Continue as a Chat</Btn>
  </div>
);

export const SplitView: React.FC<{
  session: ChatSession; targets: [CompareTarget | null, CompareTarget | null]; isStreaming: boolean; autoScroll: boolean;
  onContinue: (lane: 0 | 1) => void;
}> = ({ session, targets, isStreaming, autoScroll, onContinue }) => {
  const rows = laneRows(session.messages);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (autoScroll) end.current?.scrollIntoView({ behavior: 'smooth' }); }, [session.messages, autoScroll]);
  const labels = session.split?.labels ?? ['Left', 'Right'];
  const how = targets[0] && targets[1] && !targets[0].remote && !targets[1].remote
    ? 'Both run on this PC. If your graphics card has room for both models they answer together; otherwise the right side answers after the left.'
    : 'Cloud answers arrive at once; an answer on this PC runs next to them.';
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-5 pb-10">
      <div className="max-w-[1180px] mx-auto space-y-4">
        <div className="grid grid-cols-2 gap-2.5 sticky top-0 z-10">
          {[0, 1].map((k) => <Side key={k} t={targets[k]} label={labels[k]} canContinue={!isStreaming && rows.length > 0} onContinue={() => onContinue(k as 0 | 1)} />)}
        </div>
        {!rows.length && (
          <Empty icon={<Columns2 className="w-5 h-5" />} title="Two chats side by side"
            body={`Each message you write goes to both sides. Each side keeps its own conversation with its own model, so you can see how they differ over a whole chat. ${how} When one side wins, use Continue as a Chat to carry on with it alone.`} />
        )}
        {rows.map(({ user, replies }) => (
          <div key={user.id} className="space-y-2">
            <div className="flex justify-end gap-3">
              <div className="selectable max-w-[70%] rounded-[12px] px-3.5 py-2.5 text-[14px] leading-relaxed bg-[var(--color-accent-fill)] text-white"><MarkdownLite text={user.content} onDark /></div>
              <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 bg-[var(--color-accent-fill)] text-white"><User className="w-3.5 h-3.5" /></div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {replies.map((r, k) => (
                <div key={k} className="selectable min-w-0 rounded-[12px] px-3.5 py-2.5 text-[14px] leading-relaxed bg-[var(--color-bg-sidebar)] shadow-[0_0_0_0.5px_var(--sep)]">
                  {r?.content ? <MarkdownLite text={r.content} onDark={false} />
                    : r?.isStreaming ? <p className="flex items-center gap-1.5 text-[13px] text-[var(--color-text-muted)] animate-pulse">{r.wait ? <Clock className="w-3.5 h-3.5" /> : <Loader2 className="w-3.5 h-3.5 animate-spin" />}{r.wait ?? 'Reading your message…'}</p>
                    : <p className="text-[13px] text-[var(--color-text-muted)]">No reply.</p>}
                  {r?.interrupted && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">Stopped here.</p>}
                  {r?.tokensPerSec && !r.isStreaming ? <p className="mt-1 text-[12px] text-[var(--color-text-muted)] tabular-nums">{r.tokensPerSec} tok/s</p> : null}
                </div>
              ))}
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>
      <ScrollFade />
    </div>
  );
};
