import { ScrollFade } from '../common/PromptBox';
import { ReplyHeader } from '../common/ReplyHeader';
import React, { useEffect, useRef, useState } from 'react';
import { Bot, Brain, BrainCircuit, Globe, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, Loader2, Pencil, RefreshCw, ThumbsDown, ThumbsUp, Wrench, User, AlertCircle, PanelRight, MoreHorizontal, Undo2, GitBranch, RotateCcw, X, AlertTriangle, GraduationCap } from 'lucide-react';
import { MenuItem, Popover } from '../common/Pane';
import { branchPoints, childBranches, visibleMessages } from '../../chat/rewind';
import { ChatMessage, ChatSession } from '../../types/lotus';
import { MarkdownLite } from '../../lib/markdownLite';
import { copyText } from '../../lib/copyText';
import { thinkLabel } from '../../chat/thinkLevel';
import { openExternal } from '../../lib/open';
import { siteOf } from '../../chat/webCore';
import { Btn, IconBtn, TextArea, cx } from '../common/ui';
import { parseChoices } from '../../chat/choices';
import { ChoiceCard } from './ChoiceCard';
import { parseInstall, type InstallTarget } from '../../chat/install';
import { parseImageProposal, type ImageProposal } from '../../chat/imageProposal';
import { ImageProposalCard } from './ImageProposalCard';
import { parseVideoProposal, type VideoProposal } from '../../chat/videoProposal';
import { VideoProposalCard } from './VideoProposalCard';
import { InstallCard } from './InstallCard';
import { AgentSteps, CheckpointBar, UnverifiedNote } from './AgentSteps';
import { CodeRun, runnableLang } from './CodeRun';
import { draftLabel } from '../../chat/rethink';
import type { ChatToolCall } from '../../types/lotus';
import type { ChatSession as Session } from '../../types/lotus';
import { CompareView } from './CompareView';

interface Props {
  session: ChatSession; isStreaming: boolean; autoScroll: boolean; reasoningMode: 'collapsed' | 'expanded' | 'hidden';
  onEdit: (id: string, text: string) => void; onRegenerate: (id: string) => void; onSwitch: (id: string, d: -1 | 1) => void;
  onMemory: (id: string, v: 'confirmed' | 'forgotten') => void; onOpenArtifact: (lang: string, code: string) => void;
  /** Thumbs up / down on a reply. */
  onFeedback?: (id: string, v: 'good' | 'bad') => void;
  /** The user clicked an option on a reply's choices card. */
  onAnswer?: (msgId: string, text: string) => void;
  /** Allow / Deny on a model install the reply proposed. */
  onInstall?: (msgId: string, target: InstallTarget, allow: boolean) => void;
  /** Yes / No on an image the reply proposed (0.10.1). */
  onImage?: (msgId: string, proposal: ImageProposal, yes: boolean) => void;
  /** 0.43: Yes / No on a video the model planned. */
  onVideo?: (msgId: string, proposal: VideoProposal, yes: boolean) => void;
  /** Allow / Deny on an agent step that needs permission. */
  onStep?: (msgId: string, step: ChatToolCall, allow: boolean, always?: boolean, change?: string) => void;
  /** 0.25: "Go back to here", leave that view, and "Branch into a new chat". */
  onRewind?: (msgId: string) => void; onCancelRewind?: () => void; onBranch?: (msgId: string) => void;
  /** 0.25: every chat (for the branch map) and opening another one. */
  allSessions?: Session[]; onOpenChat?: (id: string) => void;
  /** 0.29: keep one answer of a comparison (an index, or 'combined'). */
  onKeep?: (msgId: string, choice: number | 'combined') => void;
  /** 0.33: "Save this as a skill" on a reply. */
  onSaveSkill?: (msgId: string) => void;
}

export const ThinkingDrawer: React.FC<{ m: ChatMessage; mode: 'collapsed' | 'expanded' | 'hidden' }> = ({ m, mode }) => {
  const [open, setOpen] = useState(mode === 'expanded');
  const running = m.isStreaming && !m.content;
  // Agent steps are shown on their own, always visible (AgentSteps); the drawer keeps lookups and thinking.
  const tools = (m.tools ?? []).filter((t) => !t.tool);
  if (mode === 'hidden' || (!m.thinking && !tools.length)) return null;
  const secs = m.thinkingMs ? (m.thinkingMs / 1000).toFixed(1) : null;
  return (
    <div className="mb-2 rounded-[8px] bg-[var(--hover)]">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="w-full flex items-center gap-2 px-2.5 h-8 text-[12px] text-[var(--color-text-muted)]">
        {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Brain className="w-3.5 h-3.5" />}
        <span className="font-medium">{running ? `${tools.find((t) => t.status === 'running')?.label ?? 'Reasoning'}…` : m.thinking ? `Thought${secs ? ` for ${secs}s` : ''}` : 'Steps'}</span>
        {tools.length > 0 && <span>· {tools.length} tool call{tools.length > 1 ? 's' : ''}</span>}
        <ChevronDown className={cx('w-3.5 h-3.5 ml-auto transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="px-2.5 pb-2.5 space-y-2">
          {tools.map((t) => (
            <div key={t.id} className="flex items-start gap-2 text-[12px]">
              {t.status === 'running' ? <Loader2 className="w-3.5 h-3.5 mt-px animate-spin shrink-0" /> : t.status === 'error' ? <AlertCircle className="w-3.5 h-3.5 mt-px text-[var(--c-red)] shrink-0" /> : <Wrench className="w-3.5 h-3.5 mt-px text-[var(--c-green)] shrink-0" />}
              <span><span className="font-medium">{t.label}</span>{t.detail && <span className="text-[var(--color-text-muted)]"> · {t.detail}</span>}</span>
            </div>
          ))}
          {m.thinking && <div className="selectable text-[12px] leading-relaxed text-[var(--color-text-muted)] max-h-72 overflow-y-auto"><MarkdownLite text={m.thinking} onDark={false} /></div>}
        </div>
      )}
    </div>
  );
};

export const ChatStream: React.FC<Props> = ({ session, isStreaming, autoScroll, reasoningMode, onEdit, onRegenerate, onSwitch, onMemory, onOpenArtifact, onAnswer, onInstall, onImage, onVideo, onFeedback, onStep, onRewind, onCancelRewind, onBranch, allSessions = [], onOpenChat, onKeep, onSaveSkill }) => {
  const modelName = session.model || 'The model';
  const end = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  useEffect(() => { if (autoScroll) end.current?.scrollIntoView({ behavior: 'smooth' }); }, [session.messages, isStreaming, autoScroll]);

  // 0.24: copies the reply as you see it (without the hidden choice / install / image blocks) and only says
  // "Copied" when the clipboard took it.
  const [copyFailed, setCopyFailed] = useState<string | null>(null);
  const copy = async (t: string, id: string) => {
    const ok = await copyText(t.trim());
    if (ok) { setCopied(id); setCopyFailed(null); setTimeout(() => setCopied(null), 1500); }
    else { setCopyFailed(id); setTimeout(() => setCopyFailed(null), 3000); }
  };

  // 0.25: after "Go back to here" only the messages up to that point show.
  const shown = visibleMessages(session);
  const rewound = shown.length < session.messages.length;
  const points = branchPoints(shown);
  const children = childBranches(allSessions, session.id);
  const parent = session.branchOf ? allSessions.find((x) => x.id === session.branchOf!.id) : undefined;
  const jump = (id: string) => document.getElementById(`msg-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-5 pb-10">
      {/* 0.29: a chat with compared answers gets room for two or three columns. */}
      <div className={cx('mx-auto space-y-5', shown.some((m) => m.compare) ? 'max-w-[1180px]' : 'max-w-[760px]')}>
        {(session.branchOf || points.length > 0 || children.length > 0) && (
          <BranchMap parentTitle={session.branchOf ? parent?.title ?? session.branchOf.title : null} parentGone={!!session.branchOf && !parent}
            onParent={parent && onOpenChat ? () => onOpenChat(parent.id) : undefined}
            points={points.map((p) => ({ ...p, onJump: () => jump(p.msgId) }))}
            children={children.map((c) => ({ id: c.id, title: c.title, onOpen: onOpenChat ? () => onOpenChat(c.id) : undefined }))} />
        )}
        {shown.map((m, mi) => {
          const user = m.role === 'user';
          const b = m.branch;
          const vid = user ? null : parseVideoProposal(m.content);
          const img = user || !vid ? null : parseImageProposal(vid.text);
          const inst = user || !img ? null : parseInstall(img.text);
          const parsed = user || !inst ? null : parseChoices(inst.text);
          const body = parsed ? parsed.text : m.content;
          const next = shown[mi + 1];
          const isLast = mi === shown.length - 1;
          return (
            <div key={m.id} id={`msg-${m.id}`} className={cx('group flex gap-3', user && 'flex-row-reverse')}>
              {/* 0.20: replies carry the same header as Work (face + the Soul's name); your own messages keep the round badge. */}
              {user && (
                <div className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 bg-[var(--color-accent-fill)] text-white">
                  <User className="w-3.5 h-3.5" />
                </div>
              )}
              {m.compare ? (
                <div className="min-w-0 flex-1">
                  <ReplyHeader live={!!m.isStreaming} detail={`compared ${m.compare.answers.length} answers`} />
                  <CompareView m={m} canKeep={!!onKeep && isLast && !m.isStreaming && !isStreaming} onKeep={(choice) => onKeep?.(m.id, choice)} />
                  {m.interrupted && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">Stopped here.</p>}
                  {isLast && !m.isStreaming && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">Keep one to carry on with it. If you just write your next message, the {m.compare.combine && m.content ? 'combined reply' : 'first answer'} is kept and the others stay as its other versions.</p>}
                </div>
              ) : (
              <div className={cx('min-w-0', user ? 'max-w-[85%] flex flex-col items-end' : 'max-w-full')}>
                {!user && <ReplyHeader live={!!m.isStreaming} detail={m.from ? `· ${m.from}` : undefined} />}
                {!user && <ThinkingDrawer m={m} mode={reasoningMode} />}
                {!user && <AgentSteps steps={(m.tools ?? []).filter((t) => t.tool)} onDecide={m.isStreaming && onStep ? (t, allow, always, change) => onStep(m.id, t, allow, always, change) : undefined} />}
                {!user && !m.isStreaming && <CheckpointBar steps={(m.tools ?? []).filter((t) => t.tool)} />}
                {editing === m.id ? (
                  <div className="w-[min(560px,80vw)] space-y-2">
                    <TextArea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} aria-label="Edit message" />
                    <div className="flex justify-end gap-2">
                      <Btn size="sm" variant="ghost" onClick={() => setEditing(null)}>Cancel</Btn>
                      <Btn size="sm" variant="primary" disabled={!draft.trim()} onClick={() => { onEdit(m.id, draft.trim()); setEditing(null); }}>Save as New Version</Btn>
                    </div>
                  </div>
                ) : (
                  <div className={cx('selectable rounded-[12px] px-3.5 py-2.5 text-[14px] leading-relaxed', user ? 'bg-[var(--color-accent-fill)] text-white' : 'bg-[var(--color-bg-sidebar)] shadow-[0_0_0_0.5px_var(--sep)]')}>
                    {/* 0.25: several pictures sit in a grid of thumbnails. */}
                    {(() => { const pics = (m.files ?? []).filter((f) => f.kind === 'image' && f.url); return pics.length > 0 && (
                      <div className={cx('mb-2', pics.length > 1 && 'grid grid-cols-3 gap-1.5 max-w-[372px]')}>
                        {pics.map((f, k) => <img key={`${f.name}-${k}`} src={f.url} alt={f.name} title={f.name} className={cx('rounded-[8px]', pics.length > 1 ? 'w-[120px] h-[120px] object-cover' : 'max-w-[240px]')} />)}
                      </div>
                    ); })()}
                    {m.files?.filter((f) => !(f.kind === 'image' && f.url)).map((f, k) => <span key={`${f.name}-${k}`} className="mb-2 mr-1 inline-flex items-center gap-1 px-2 h-6 rounded-[6px] bg-black/10 text-[12px]"><FileText className="w-3 h-3" />{f.name}</span>)}
                    {m.attachment && <img src={m.attachment.url} alt={m.attachment.name} className="mb-2 max-w-[240px] rounded-[8px]" />}
                    {body
                      ? <MarkdownLite text={body} onDark={user} sources={m.sources}
                          codeActions={(lang, code) => (<>
                            <button type="button" onClick={() => void copyText(code)} className="h-6 px-2 rounded-[5px] bg-black/50 text-white text-[12px]">Copy</button>
                            <button type="button" onClick={() => onOpenArtifact(lang, code)} className="h-6 px-2 rounded-[5px] bg-black/50 text-white text-[12px] inline-flex items-center gap-1"><PanelRight className="w-3 h-3" />Open in Artifacts</button>
                          </>)}
                          codeFooter={user || m.isStreaming ? undefined : (lang, code) => (runnableLang(lang) ? <CodeRun lang={lang} code={code} /> : null)} />
                      : m.isStreaming ? <span className="text-[var(--color-text-muted)] animate-pulse">{m.tools?.some((t) => t.status === 'waiting') ? 'Waiting for your answer above…' : m.tools?.find((t) => t.status === 'running')?.label.concat('…') ?? (m.thinking ? `${modelName} is reasoning before it answers…` : `${modelName} is reading your message…`)}</span> : null}
                    {vid?.pending && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)] animate-pulse">Writing the video plan…</p>}
                    {img?.pending && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)] animate-pulse">Choosing the image settings…</p>}
                    {inst?.pending && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)] animate-pulse">Preparing an install request…</p>}
                    {parsed?.pending && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)] animate-pulse">Preparing options…</p>}
                    {m.interrupted && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">Stopped here.</p>}
                    {!!m.unverified?.length && !m.isStreaming && <UnverifiedNote items={m.unverified} />}
                    {!!m.drafts?.length && !m.isStreaming && (
                      <details className="group mt-2 text-[12px]">
                        <summary className="cursor-default list-none inline-flex items-center gap-1 text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]"><span className="transition-transform group-open:rotate-90">›</span>Rethought {m.drafts.length} time{m.drafts.length > 1 ? 's' : ''}: earlier versions</summary>
                        <div className="mt-1.5 space-y-2">
                          {m.drafts.map((d, i) => (
                            <div key={i} className="pl-3 border-l-2 border-[var(--sep)]">
                              <p className="font-semibold text-[var(--color-text-muted)] mb-0.5">{draftLabel(i, m.drafts!.length + 1)}</p>
                              <div className="text-[13px] text-[var(--color-text-muted)] leading-relaxed"><MarkdownLite text={d} onDark={false} /></div>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                )}

                {parsed?.poll && !m.isStreaming && (
                  <ChoiceCard poll={parsed.poll} enabled={!!onAnswer && isLast && !isStreaming}
                    answered={m.pollAnswer ?? (next?.role === 'user' ? next.content : undefined)}
                    onAnswer={(text) => onAnswer?.(m.id, text)} />
                )}

                {vid && (vid.proposal || vid.problem) && !m.isStreaming && (
                  <VideoProposalCard proposal={vid.proposal} problem={vid.problem} decision={m.videoGen}
                    enabled={!!onVideo && !isStreaming && !m.videoGen}
                    onDecide={(yes) => vid.proposal && onVideo?.(m.id, vid.proposal, yes)} />
                )}

                {img && (img.proposal || img.problem) && !m.isStreaming && (
                  <ImageProposalCard proposal={img.proposal} problem={img.problem} decision={m.imageGen}
                    enabled={!!onImage && !isStreaming && !m.imageGen}
                    onDecide={(yes) => img.proposal && onImage?.(m.id, img.proposal, yes)} />
                )}

                {inst && (inst.target || inst.problem) && !m.isStreaming && (
                  <InstallCard target={inst.target} problem={inst.problem} decision={m.install}
                    enabled={!!onInstall && isLast && !isStreaming}
                    onDecide={(allow) => inst.target && onInstall?.(m.id, inst.target, allow)} />
                )}

                {m.sources && m.sources.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {m.sources.map((s) => (
                      <button key={s.n} type="button" onClick={() => void openExternal(s.url)} title={s.title}
                        className="inline-flex items-center gap-1.5 h-6 px-2 max-w-[260px] rounded-[6px] text-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] hover:bg-[var(--hover)]">
                        <span className="font-semibold text-[var(--color-accent-vibrant)]">{s.n}</span>{siteOf(s.url) && <span className="text-[var(--color-text-muted)] shrink-0">{siteOf(s.url)}</span>}<span className="truncate">{s.title}</span><ExternalLink className="w-3 h-3 shrink-0 opacity-60" />
                      </button>
                    ))}
                    {m.sourcesThin && <span className="inline-flex items-center gap-1 h-6 px-2 rounded-[6px] text-[12px] text-[var(--c-orange)] bg-[color-mix(in_srgb,var(--c-orange)_12%,transparent)]" title="The web search found fewer than 3 results, or all from one site. Check before relying on this answer."><AlertTriangle className="w-3 h-3" />Few sources</span>}
                  </div>
                )}

                {m.memoryEvent && (
                  <div className="mt-1.5 flex items-center gap-2 text-[12px] text-[var(--color-text-muted)]" role="status">
                    <span>{m.memoryEvent.status === 'forgotten' ? 'Forgotten' : m.memoryEvent.kind === 'instruction' ? 'Standing instruction saved' : 'Saved to memory'}: “{m.memoryEvent.text}”</span>
                    {m.memoryEvent.status === 'saved' && (<>
                      <IconBtn label="Keep this" className="!w-6 !h-6" onClick={() => onMemory(m.id, 'confirmed')}><ThumbsUp className="w-3.5 h-3.5" /></IconBtn>
                      <IconBtn label="Forget this" className="!w-6 !h-6" onClick={() => onMemory(m.id, 'forgotten')}><ThumbsDown className="w-3.5 h-3.5" /></IconBtn>
                    </>)}
                    {m.memoryEvent.status === 'confirmed' && <Check className="w-3.5 h-3.5 text-[var(--c-green)]" aria-label="Kept" />}
                  </div>
                )}

                {!user && !m.isStreaming && (m.recall || m.mode) && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[var(--color-text-muted)]">
                    {m.mode?.thinking && <span className="inline-flex items-center gap-1"><Brain className="w-3 h-3" />{m.mode.think ? `Thinking: ${thinkLabel(m.mode.think)}` : 'Thinking mode'}</span>}
                    {m.mode?.web && <span className="inline-flex items-center gap-1"><Globe className="w-3 h-3" />Web search</span>}
                    {m.recall && (() => {
                      const r = m.recall;
                      const parts = [
                        r.memories ? `${r.memories} memor${r.memories === 1 ? 'y' : 'ies'}` : '',
                        r.sessions ? `${r.sessions} past chat${r.sessions === 1 ? '' : 's'}` : '',
                        r.skills.length ? `skill${r.skills.length > 1 ? 's' : ''}: ${r.skills.join(', ')}` : '',
                        r.projectFiles ? `${r.projectFiles} project file${r.projectFiles === 1 ? '' : 's'}` : '',
                      ].filter(Boolean);
                      return parts.length ? <span className="inline-flex items-center gap-1" title="What long-term memory added to this reply"><BrainCircuit className="w-3 h-3" />Used {parts.join(' · ')}</span> : null;
                    })()}
                  </div>
                )}

                {/* HIG Generative AI: edit, retry and feedback sit next to the output. The latest reply always shows them. */}
                {!user && m.feedbackNote && <p role="status" className="mt-1 text-[12px] text-[var(--color-text-muted)]">{m.feedbackNote}</p>}
                {!user && onSaveSkill && !m.isStreaming && (m.skillSaved || (m.feedback === 'good' && (m.tools ?? []).filter((t) => t.status === 'done').length >= 2)) && (
                  <p role="status" className="mt-1 flex items-center gap-2 text-[12px] text-[var(--color-text-muted)]">
                    <GraduationCap className="w-3.5 h-3.5" />
                    {!m.skillSaved && <>That went well. Save how it was done, so Lotus does it the same way next time?<Btn size="sm" variant="secondary" onClick={() => onSaveSkill(m.id)}>Save as Skill</Btn></>}
                    {m.skillSaved?.status === 'saving' && <><Loader2 className="w-3 h-3 animate-spin" />Writing the skill…</>}
                    {m.skillSaved?.status === 'saved' && <>Saved as the skill “{m.skillSaved.name}” (Assistant → Skills).</>}
                    {m.skillSaved?.status === 'error' && <span className="text-[var(--c-red)]">{m.skillSaved.error}</span>}
                  </p>
                )}
                <div className={cx('mt-1 flex items-center gap-0.5 h-6 transition-opacity', !(isLast && !user && !m.isStreaming) && 'opacity-0 group-hover:opacity-100 focus-within:opacity-100', user && 'flex-row-reverse')}>
                  {b && b.list.length > 1 && (
                    <span className="inline-flex items-center text-[12px] text-[var(--color-text-muted)] tabular-nums">
                      <IconBtn label="Previous version" className="!w-5 !h-5" disabled={b.index === 0} onClick={() => onSwitch(m.id, -1)}><ChevronLeft className="w-3.5 h-3.5" /></IconBtn>
                      {b.index + 1} / {b.list.length}
                      <IconBtn label="Next version" className="!w-5 !h-5" disabled={b.index === b.list.length - 1} onClick={() => onSwitch(m.id, 1)}><ChevronRight className="w-3.5 h-3.5" /></IconBtn>
                    </span>
                  )}
                  {user && !isStreaming && <IconBtn label="Edit message" className="!w-6 !h-6" onClick={() => { setDraft(m.content); setEditing(m.id); }}><Pencil className="w-3.5 h-3.5" /></IconBtn>}
                  <IconBtn label={copied === m.id ? 'Copied' : 'Copy'} className="!w-6 !h-6" onClick={() => void copy(user ? m.content : body, m.id)}>{copied === m.id ? <Check className="w-3.5 h-3.5 text-[var(--c-green)]" /> : <Copy className="w-3.5 h-3.5" />}</IconBtn>
                  {copyFailed === m.id && <span role="alert" className="text-[12px] text-[var(--c-red)]">Couldn’t copy. Select the text and press Ctrl+C.</span>}
                  {!user && !m.isStreaming && !isStreaming && <IconBtn label="Try again" className="!w-6 !h-6" onClick={() => onRegenerate(m.id)}><RefreshCw className="w-3.5 h-3.5" /></IconBtn>}
                  {!m.isStreaming && !isStreaming && (onRewind || onBranch || onSaveSkill) && (
                    <Popover align={user ? 'right' : 'left'} up trigger={(_o, t) => <IconBtn label="More" className="!w-6 !h-6" onClick={t}><MoreHorizontal className="w-3.5 h-3.5" /></IconBtn>}>
                      {(close) => (<div className="w-[250px]">
                        {onRewind && !isLast && <MenuItem onClick={() => { onRewind(m.id); close(); }}><Undo2 className="w-3.5 h-3.5" />Go back to here</MenuItem>}
                        {user && <MenuItem onClick={() => { onEdit(m.id, m.content); close(); }}><RotateCcw className="w-3.5 h-3.5" />Retry from here</MenuItem>}
                        {onBranch && <MenuItem onClick={() => { onBranch(m.id); close(); }}><GitBranch className="w-3.5 h-3.5" />Branch into a new chat</MenuItem>}
                        {onSaveSkill && !user && m.content.trim() && <MenuItem onClick={() => { onSaveSkill(m.id); close(); }}><GraduationCap className="w-3.5 h-3.5" />Save this as a skill</MenuItem>}
                      </div>)}
                    </Popover>
                  )}
                  {!user && !m.isStreaming && onFeedback && (<>
                    <IconBtn label="Good reply" active={m.feedback === 'good'} className="!w-6 !h-6" onClick={() => onFeedback(m.id, 'good')}><ThumbsUp className="w-3.5 h-3.5" /></IconBtn>
                    <IconBtn label="Bad reply" active={m.feedback === 'bad'} className="!w-6 !h-6" onClick={() => onFeedback(m.id, 'bad')}><ThumbsDown className="w-3.5 h-3.5" /></IconBtn>
                  </>)}
                  {!user && m.tokensPerSec ? <span className="ml-1.5 text-[12px] text-[var(--color-text-muted)] tabular-nums">{m.tokensPerSec} tok/s</span> : null}
                </div>
              </div>
              )}
            </div>
          );
        })}
        {rewound && (
          <div role="status" className="flex items-center gap-2 px-3 py-2 rounded-[10px] bg-[var(--color-accent-pastel)] text-[13px]">
            <Undo2 className="w-4 h-4 shrink-0 text-[var(--color-accent-vibrant)]" />
            <span className="flex-1">You went back to here. Your next message starts a new version; the {session.messages.length - shown.length} later message{session.messages.length - shown.length === 1 ? '' : 's'} stay{session.messages.length - shown.length === 1 ? 's' : ''} as the other version.</span>
            {onCancelRewind && <Btn size="sm" variant="ghost" icon={<X className="w-3.5 h-3.5" />} onClick={onCancelRewind}>Show All Again</Btn>}
          </div>
        )}
        <div ref={end} />
      </div>
      <ScrollFade />
    </div>
  );
};

/** 0.25: the small branch map at the top of a chat: where it came from, places with other versions, and chats branched off it. */
const BranchMap: React.FC<{
  parentTitle: string | null; parentGone: boolean; onParent?: () => void;
  points: { msgId: string; index: number; versions: number; current: number; preview: string; onJump: () => void }[];
  children: { id: string; title: string; onOpen?: () => void }[];
}> = ({ parentTitle, parentGone, onParent, points, children }) => {
  const [open, setOpen] = useState(false);
  const parts = [
    points.length ? `${points.length} place${points.length === 1 ? '' : 's'} with other versions` : '',
    children.length ? `branched into ${children.length} new chat${children.length === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  return (
    <div className="rounded-[10px] bg-[var(--color-bg-sidebar)] shadow-[0_0_0_0.5px_var(--sep)] text-[12px]">
      <div className="flex items-center gap-2 px-3 h-8 text-[var(--color-text-muted)]">
        <GitBranch className="w-3.5 h-3.5 shrink-0" />
        {parentTitle !== null && (
          <span className="truncate">Branched from {onParent ? <button type="button" onClick={onParent} className="font-medium text-[var(--color-accent-vibrant)] hover:underline">{parentTitle}</button> : <span className="font-medium">{parentTitle}</span>}{parentGone ? ' (deleted)' : ''}</span>
        )}
        {parentTitle !== null && parts.length > 0 && <span aria-hidden="true">·</span>}
        {parts.length > 0 && (
          <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 hover:text-[var(--color-text-main)]">
            {parts.join(' · ')}<ChevronDown className={cx('w-3 h-3 transition-transform', open && 'rotate-180')} />
          </button>
        )}
      </div>
      {open && parts.length > 0 && (
        <ol className="px-3 pb-2.5 space-y-1" aria-label="Branch map">
          {points.map((p) => (
            <li key={p.msgId} className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-[var(--color-accent-vibrant)] shrink-0" aria-hidden="true" />
              <button type="button" onClick={p.onJump} className="truncate text-left hover:underline">Message {p.index + 1}: “{p.preview || '…'}”</button>
              <span className="ml-auto shrink-0 tabular-nums text-[var(--color-text-muted)]">version {p.current} of {p.versions}</span>
            </li>
          ))}
          {children.map((c) => (
            <li key={c.id} className="flex items-center gap-2">
              <GitBranch className="w-3 h-3 shrink-0 text-[var(--color-text-muted)]" aria-hidden="true" />
              {c.onOpen ? <button type="button" onClick={c.onOpen} className="truncate text-left hover:underline">{c.title}</button> : <span className="truncate">{c.title}</span>}
              <span className="ml-auto shrink-0 text-[var(--color-text-muted)]">new chat</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};
