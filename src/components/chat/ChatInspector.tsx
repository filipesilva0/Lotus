import { RETHINK_CHOICES, canRethink } from '../../chat/rethink';
import React, { useEffect, useMemo, useState } from 'react';
import { Code2, Copy, Download, FileText, Layers, FlaskConical, SlidersHorizontal, Trash2, X, ExternalLink, Dices, FolderOpen, RefreshCw, Sparkles, AlertTriangle } from 'lucide-react';
import { DEFAULT_TEMPERATURE, temperatureWarning } from '../../chat/sampling';
import type { ContextFile } from '../../context/discover';
import { useMemoryStore } from '../../memory/store';
import { TIER_LABEL, tierOf } from '../../memory/layers';
import { useHardware } from '../../hardware/monitor';
import { ChatMessage, ChatSession, ContextItem, LotusSettings, MemoryItem } from '../../types/lotus';
import { artifactsFrom, contextTokens } from '../../chat/helpers';
import { InspectorPane, KV, Section, SliderField } from '../common/Pane';
import { Banner, Btn, Checkbox, IconBtn, Segmented, Slider, Stepper, TextInput, cx } from '../common/ui';
import { chatFit } from '../../lib/builtins';
import { CONTEXT_STOPS, contextVerdict, contextWords, nearestStop, type FitNumbers } from '../../models/contextFit';
import { openExternal } from '../../lib/open';
import { RawExchange } from '../../hooks/useChat';
import { count } from '../../lib/plural';
import { offerUndo } from '../common/Alerts';
import { copyText } from '../../lib/copyText';
import { searchPassages } from '../../lib/docSearch';

export type InspectorTab = 'artifacts' | 'context' | 'research' | 'params';

interface Props {
  tab: InspectorTab; onTab: (t: InspectorTab) => void;
  session: ChatSession; settings: LotusSettings; onSettings: (p: Partial<LotusSettings>) => void;
  memory: MemoryItem[]; onMemory: (m: MemoryItem[]) => void;
  onContext: (fn: (c: ContextItem[]) => ContextItem[]) => void;
  onAddFiles: (files: File[]) => void;
  raw: RawExchange | null;
  focusArtifact: { code: string; nonce: number } | null;
  searchOn: boolean; onToggleSearch: () => void;
  project: { files: ContextFile[]; loading: boolean; error: string | null; refresh: () => void };
  onFolder: (path: string | null) => void;
  onToggleFile: (rel: string) => void;
}

const TABS: { id: InspectorTab; label: string; icon: React.ReactNode }[] = [
  { id: 'artifacts', label: 'Artifacts', icon: <Code2 className="w-3.5 h-3.5" /> },
  { id: 'context', label: 'Context', icon: <Layers className="w-3.5 h-3.5" /> },
  { id: 'research', label: 'Sources', icon: <FlaskConical className="w-3.5 h-3.5" /> },
  { id: 'params', label: 'Model', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
];

// ── Artifacts ─────────────────────────────────────────────────────────────
const PREVIEWABLE = ['html', 'svg', 'xml'];
const ArtifactsTab: React.FC<{ messages: ChatMessage[]; focus: Props['focusArtifact'] }> = ({ messages, focus }) => {
  const list = artifactsFrom(messages);
  const [id, setId] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<'preview' | 'code'>('preview');
  useEffect(() => { if (focus) { const hit = list.find((a) => a.code.trim() === focus.code.trim()); if (hit) setId(hit.id); } }, [focus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = list.find((a) => a.id === id) ?? list[list.length - 1];
  if (!cur) return <p className="p-4 text-[13px] text-[var(--color-text-muted)]">Code the model writes shows up here. HTML and SVG can be previewed; any code can be edited and copied.</p>;
  const code = edits[cur.id] ?? cur.code;
  const canPreview = PREVIEWABLE.includes(cur.lang);
  const doc = cur.lang === 'svg' ? `<!doctype html><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${code}</body>` : code;
  const download = () => {
    const ext = { html: 'html', svg: 'svg', css: 'css', javascript: 'js', js: 'js', typescript: 'ts', python: 'py', json: 'json' }[cur.lang] ?? 'txt';
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([code])); a.download = `artifact.${ext}`; a.click();
  };
  return (
    <div className="flex flex-col min-h-0 flex-1">
      <div className="p-3 space-y-2 border-b border-[var(--sep)]">
        <select aria-label="Artifact" value={cur.id} onChange={(e) => setId(e.target.value)} className="w-full h-7 px-2 rounded-[6px] bg-[var(--color-bg-card)] text-[13px] shadow-[0_0_0_0.5px_var(--sep)]">
          {list.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
        </select>
        <div className="flex items-center gap-2">
          {canPreview && <Segmented label="View" value={mode} onChange={setMode} options={[{ id: 'preview', label: 'Preview' }, { id: 'code', label: 'Code' }]} />}
          <div className="flex-1" />
          <IconBtn label="Copy code" onClick={() => void copyText(code)}><Copy className="w-3.5 h-3.5" /></IconBtn>
          <IconBtn label="Download" onClick={download}><Download className="w-3.5 h-3.5" /></IconBtn>
        </div>
      </div>
      {canPreview && mode === 'preview' ? (
        <>
          <iframe title="Artifact preview" srcDoc={doc} sandbox="" className="flex-1 min-h-[240px] w-full bg-white" />
          <p className="px-3 py-2 text-[12px] text-[var(--color-text-muted)] border-t border-[var(--sep)]">Previews run without scripts, for safety. Layout, styles and SVG graphics render; JavaScript does not.</p>
        </>
      ) : (
        <textarea aria-label="Edit code" spellCheck={false} value={code} onChange={(e) => setEdits((x) => ({ ...x, [cur.id]: e.target.value }))}
          className="flex-1 min-h-[240px] w-full resize-none p-3 font-mono text-[12px] leading-relaxed bg-transparent focus:outline-none" />
      )}
    </div>
  );
};

// ── Context & memory ──────────────────────────────────────────────────────
const KIND_LABEL: Record<ContextFile['kind'], string> = { soul: 'Persona', rules: 'Rules', memory: 'Memory' };

const ContextTab: React.FC<Pick<Props, 'session' | 'memory' | 'onMemory' | 'onContext' | 'onAddFiles' | 'settings' | 'project' | 'onFolder' | 'onToggleFile'>> = ({ session, memory, onMemory, onContext, onAddFiles, settings, project, onFolder, onToggleFile }) => {
  const items = session.context ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [peek, setPeek] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const { status, error: memError } = useMemoryStore();
  const toks = contextTokens(items);
  const memOn = !session.incognito && !session.memoryOff;
  // 0.22: other chats' notes are not this chat's business.
  const mine = memory.filter((m) => tierOf(m) !== 'chat' || m.chatId === session.id);
  const shown = filter ? mine.filter((m) => m.text.toLowerCase().includes(filter.toLowerCase())) : mine;
  // 0.33: search inside the mounted files (with page numbers), and tick the parts to send.
  const [inside, setInside] = useState('');
  const insideHits = useMemo(() => (inside.trim() ? searchPassages(items.flatMap((it) => it.chunks.map((c) => ({ file: c.id, label: c.page ?? '', n: 0, text: c.text }))), inside, 12) : []), [inside, items]);
  const nameOf = (chunkId: string) => items.find((it) => it.chunks.some((c) => c.id === chunkId))?.name ?? '';
  const chunkOn = (chunkId: string) => items.some((it) => it.chunks.some((c) => c.id === chunkId && c.on));
  const setChunk = (chunkId: string, on: boolean) => onContext((c) => c.map((x) => ({ ...x, chunks: x.chunks.map((k) => (k.id === chunkId ? { ...k, on } : k)) })));
  // 0.33: what this chat taught Lotus (any layer), newest first.
  const fromHere = memory.filter((m) => m.fromChat === session.id || (tierOf(m) === 'chat' && m.chatId === session.id)).sort((a, b) => (b.updated ?? b.ts) - (a.updated ?? a.ts));
  const pickFolder = async () => {
    const { isTauri } = await import('../../lib/http');
    if (!isTauri) return;
    const { open: pick } = await import('@tauri-apps/plugin-dialog');
    const p = await pick({ title: 'Choose a workspace folder for this chat', directory: true, multiple: false });
    if (typeof p === 'string') onFolder(p);
  };
  return (
    <div className="overflow-y-auto flex-1">
      <Section title="Workspace folder" hint="Lotus reads the folder's context files (SOUL.md, memory.md, AGENTS.md, CLAUDE.md, .hermes.md, .cursorrules, .cursor/rules, .lotus/…) and applies them to this chat. It never writes to them."
        action={session.folder
          ? <span className="flex items-center gap-1"><IconBtn label="Scan again" className="!w-6 !h-6" onClick={project.refresh}><RefreshCw className={cx('w-3.5 h-3.5', project.loading && 'animate-spin')} /></IconBtn><IconBtn label="Remove folder" className="!w-6 !h-6" onClick={() => onFolder(null)}><X className="w-3.5 h-3.5" /></IconBtn></span>
          : <button type="button" className="text-[12px] font-medium text-[var(--color-accent-vibrant)]" onClick={() => void pickFolder()}>Choose…</button>}>
        {!session.folder && <p className="text-[13px] text-[var(--color-text-muted)]">No folder. Choose one to give this chat a project's persona, rules and memory.</p>}
        {session.folder && (<>
          <button type="button" onClick={() => void pickFolder()} className="w-full flex items-center gap-1.5 text-left text-[12px] mb-2 hover:underline" title={session.folder}><FolderOpen className="w-3.5 h-3.5 shrink-0" /><span className="truncate">{session.folder}</span></button>
          {project.error && <Banner tone="error">{project.error}</Banner>}
          {!project.loading && !project.error && !project.files.length && <p className="text-[13px] text-[var(--color-text-muted)]">No context files found in this folder.</p>}
          <ul className="space-y-1">
            {project.files.map((f) => {
              const off = session.folderOff?.includes(f.rel) ?? false;
              const memSkip = f.kind === 'memory' && !memOn;
              return (
                <li key={f.rel} className="rounded-[8px] bg-[var(--hover)]">
                  <div className="flex items-center gap-2 px-2.5 h-8">
                    <input type="checkbox" aria-label={`Apply ${f.rel}`} checked={!off} onChange={() => onToggleFile(f.rel)} />
                    <button type="button" className={cx('flex-1 min-w-0 flex items-center gap-1.5 text-left text-[13px]', (off || memSkip) && 'opacity-50')} aria-expanded={peek === f.rel} onClick={() => setPeek(peek === f.rel ? null : f.rel)}>
                      <span className="truncate">{f.rel}</span>
                    </button>
                    <span className="text-[12px] text-[var(--color-text-muted)]">{KIND_LABEL[f.kind]}</span>
                  </div>
                  {peek === f.rel && <pre className="mx-2.5 mb-2 p-2 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-[6px] bg-[var(--color-bg-card)] text-[12px] leading-snug font-mono">{f.content.slice(0, 2000)}{f.truncated ? '\n…(longer file: the first 24 KB is used)' : ''}</pre>}
                  {memSkip && !off && <p className="px-2.5 pb-1.5 text-[12px] text-[var(--color-text-muted)]">Not applied while memory is off for this chat.</p>}
                </li>
              );
            })}
          </ul>
        </>)}
      </Section>
      <Section title="Mounted files" hint="Only ticked parts are sent with each message. When a big document doesn't fit, the parts that best match your message are sent, with their page numbers."
        action={<label className="text-[12px] font-medium text-[var(--color-accent-vibrant)] cursor-default"><input type="file" multiple className="sr-only" aria-label="Mount files" onChange={(e) => { if (e.target.files) onAddFiles(Array.from(e.target.files)); e.target.value = ''; }} />+ Add</label>}>
        {!items.length && <p className="text-[13px] text-[var(--color-text-muted)]">No files mounted. Attach a document, text or code file in the composer, or add one here.</p>}
        {items.length > 0 && (
          <div className="mb-2">
            <TextInput value={inside} onChange={(e) => setInside(e.target.value)} placeholder="Search inside these files" aria-label="Search inside the mounted files" />
            {inside.trim() && (
              <div className="mt-1.5 rounded-[8px] bg-[var(--hover)] p-2">
                {!insideHits.length ? <p className="text-[12px] text-[var(--color-text-muted)]">Nothing about that in these files.</p> : (<>
                  <ul className="space-y-1.5">
                    {insideHits.map((h) => (
                      <li key={h.file} className="text-[12px] leading-snug">
                        <label className="flex items-start gap-1.5">
                          <input type="checkbox" className="mt-0.5" checked={chunkOn(h.file)} onChange={(e) => setChunk(h.file, e.target.checked)} aria-label={`Send ${h.label || 'this part'}`} />
                          <span><span className="font-semibold">{nameOf(h.file)}{h.label ? `, ${h.label}` : ''}</span> · {h.snippet}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="mt-2 text-[12px] font-medium text-[var(--color-accent-vibrant)]" onClick={() => onContext((c) => c.map((x) => ({ ...x, chunks: x.chunks.map((k) => ({ ...k, on: insideHits.some((h) => h.file === k.id) })) })))}>Send only these {insideHits.length} parts</button>
                </>)}
              </div>
            )}
          </div>
        )}
        <div className="space-y-2">
          {items.map((it) => {
            const on = it.chunks.filter((c) => c.on).length;
            return (
              <div key={it.id} className="rounded-[8px] bg-[var(--hover)]">
                <div className="flex items-center gap-2 px-2.5 h-8">
                  <input type="checkbox" aria-label={`Include ${it.name}`} checked={on === it.chunks.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < it.chunks.length; }}
                    onChange={(e) => onContext((c) => c.map((x) => (x.id === it.id ? { ...x, chunks: x.chunks.map((k) => ({ ...k, on: e.target.checked })) } : x)))} />
                  <button type="button" className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-[13px]" onClick={() => setOpen(open === it.id ? null : it.id)} aria-expanded={open === it.id}>
                    <FileText className="w-3.5 h-3.5 shrink-0" /><span className="truncate">{it.name}</span><span className="ml-auto text-[12px] text-[var(--color-text-muted)] tabular-nums">{on}/{it.chunks.length}</span>
                  </button>
                  <IconBtn label={`Remove ${it.name}`} className="!w-6 !h-6" onClick={() => onContext((c) => c.filter((x) => x.id !== it.id))}><X className="w-3.5 h-3.5" /></IconBtn>
                </div>
                {open === it.id && (
                  <div className="px-2.5 pb-2 space-y-1">
                    {it.chunks.map((k, i) => (
                      <label key={k.id} className={cx('flex items-start gap-2 p-1.5 rounded-[6px] text-[12px] leading-snug bg-[var(--color-bg-card)]', !k.on && 'opacity-50')}>
                        <input type="checkbox" className="mt-0.5" checked={k.on} onChange={(e) => onContext((c) => c.map((x) => (x.id === it.id ? { ...x, chunks: x.chunks.map((z) => (z.id === k.id ? { ...z, on: e.target.checked } : z)) } : x)))} />
                        <span><span className="font-semibold">Chunk {i + 1}{k.page ? ` (${k.page})` : ''}</span> · {k.text.slice(0, 140).replace(/\s+/g, ' ')}…</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {items.length > 0 && <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">About {toks.toLocaleString()} tokens of the {settings.contextWindow.toLocaleString()}-token window.</p>}
      </Section>
      {fromHere.length > 0 && (
        <Section title="Remembered from this chat" hint="What Lotus kept from this conversation, and why. Forget anything that is wrong.">
          <ul className="space-y-1.5">
            {fromHere.map((m) => (
              <li key={m.id} className="flex items-start gap-2 text-[13px]">
                <span className="px-1.5 rounded-[4px] bg-[var(--hover)] text-[12px] font-semibold mt-0.5 shrink-0">{m.kind === 'instruction' ? 'Rule' : TIER_LABEL[tierOf(m)]}</span>
                <span className="flex-1">{m.text}{m.why && <span className="block text-[12px] text-[var(--color-text-muted)] italic">Why: {m.why}</span>}</span>
                <IconBtn label="Forget" className="!w-6 !h-6" onClick={() => { const before = memory; onMemory(memory.filter((x) => x.id !== m.id)); offerUndo('Memory forgotten', () => onMemory(before), () => undefined); }}><Trash2 className="w-3.5 h-3.5" /></IconBtn>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Memory & instructions" hint={memOn
        ? 'Lotus saves what you ask it to (“remember …”, “from now on …”) and learns as you talk: lasting facts go to long-term memory, current plans to short-term, and notes about this chat stay with this chat. Only what fits each message is sent. Learned items are marked; remove anything that is wrong.'
        : session.incognito ? 'Incognito: this chat reads no memories and creates none.' : 'Memory is off for this chat (header button): nothing is recalled or learned until you turn it back on.'}>
        {memError && <Banner tone="error">{memError}</Banner>}
        {mine.length > 6 && <TextInput value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter memories" aria-label="Filter memories" className="mb-2" />}
        {!mine.length && <p className="text-[13px] text-[var(--color-text-muted)]">Nothing stored yet.</p>}
        <ul className="space-y-1">
          {shown.map((m) => (
            <li key={m.id} className="flex items-start gap-2 text-[13px]">
              <span className="px-1.5 rounded-[4px] bg-[var(--hover)] text-[12px] font-semibold mt-0.5 shrink-0" title={m.kind === 'memory' ? 'Fact' : 'Rule'}>{m.kind === 'instruction' ? 'Rule' : TIER_LABEL[tierOf(m)]}</span>
              <span className="flex-1">{m.text}{m.source === 'auto' && <span className="ml-1.5 inline-flex items-center gap-0.5 text-[12px] text-[var(--color-text-muted)]" title="Learned from a conversation"><Sparkles className="w-3 h-3" />learned</span>}</span>
              <IconBtn label="Forget" className="!w-6 !h-6" onClick={() => { const before = memory; onMemory(memory.filter((x) => x.id !== m.id)); offerUndo('Memory forgotten', () => onMemory(before), () => undefined); }}><Trash2 className="w-3.5 h-3.5" /></IconBtn>
            </li>
          ))}
        </ul>
        {status && (
          <p className="mt-2 text-[12px] text-[var(--color-text-muted)] leading-snug">
            {status.native
              ? `${count(status.messages, 'message')} searchable · ${count(status.skills, 'skill')} · ${status.fts5 ? 'SQLite full-text search (FTS5)' : 'SQLite (FTS5 unavailable: simple search)'} · stored only on this computer`
              : 'Browser preview: memory is kept in this browser only.'}
          </p>
        )}
      </Section>
    </div>
  );
};

// ── Research ──────────────────────────────────────────────────────────────
const ResearchTab: React.FC<Pick<Props, 'session' | 'searchOn' | 'onToggleSearch'>> = ({ session, searchOn, onToggleSearch }) => {
  const withWork = session.messages.filter((m) => m.tools?.length || m.sources?.length);
  return (
    <div className="overflow-y-auto flex-1">
      <Section title="Source search" hint="When on, your message's keywords are sent to OpenAlex, arXiv and PubMed (not the model). The best matches are given to the model, which cites them as [1], [2]…">
        <Checkbox checked={searchOn} onChange={onToggleSearch} label="Search academic sources before answering" />
      </Section>
      {!withWork.length && <p className="p-4 text-[13px] text-[var(--color-text-muted)]">Queries and sources from this conversation will be listed here.</p>}
      {withWork.map((m) => (
        <Section key={m.id} title={`Reply at ${m.timestamp}`}>
          <div className="space-y-1.5 mb-2">
            {m.tools?.map((t) => <p key={t.id} className="text-[12px]"><span className={cx('inline-block w-1.5 h-1.5 rounded-full mr-1.5', t.status === 'done' && t.empty ? 'bg-[var(--color-text-muted)]' : t.status === 'done' ? 'bg-[var(--c-green)]' : t.status === 'error' ? 'bg-[var(--c-red)]' : 'bg-[var(--c-orange)]')} /><span className="font-medium">{t.label}</span><span className="text-[var(--color-text-muted)]"> · {t.detail}</span></p>)}
          </div>
          <div className="space-y-1.5">
            {m.sources?.map((s) => (
              <button key={s.n} type="button" onClick={() => void openExternal(s.url)} className="w-full text-left p-2 rounded-[8px] bg-[var(--hover)] hover:bg-[var(--pressed)]">
                <span className="flex items-start gap-2 text-[12px]"><span className="font-semibold text-[var(--color-accent-vibrant)]">[{s.n}]</span><span className="flex-1 leading-snug">{s.title}</span><ExternalLink className="w-3 h-3 mt-0.5 opacity-60" /></span>
                <span className="block mt-0.5 ml-6 text-[12px] text-[var(--color-text-muted)]">{[s.repo, s.year].filter(Boolean).join(' · ')}</span>
              </button>
            ))}
          </div>
        </Section>
      ))}
    </div>
  );
};

// ── Parameters & developer ────────────────────────────────────────────────
/** Rethink (Nemotron): the model reviews its own answer and writes it again (chat/rethink.ts). */
const RethinkSection: React.FC<Pick<Props, 'settings' | 'onSettings'>> = ({ settings: s, onSettings: set }) => {
  const n = s.rethink || 1;
  return (
    <Section title="Rethink" hint="After answering, the model reads its own answer again, checks it for mistakes and gaps, and writes a better version. More times give more careful answers but take longer.">
      <div className="flex flex-wrap gap-1.5 mb-2" role="radiogroup" aria-label="Rethink">
        {RETHINK_CHOICES.map((c) => (
          <button key={c.rounds} type="button" role="radio" aria-checked={n === c.rounds} onClick={() => set({ rethink: c.rounds })}
            className={cx('h-7 px-2.5 rounded-full text-[12px]', n === c.rounds ? 'bg-[var(--color-accent-pastel)] text-[var(--color-accent-vibrant)] font-medium' : 'bg-[var(--hover)] hover:bg-[var(--pressed)]')}>{c.label}</button>
        ))}
      </div>
      <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">{n === 1 ? 'Answers once, as usual.' : `Writes ${n} versions and shows the last; the earlier ones stay under the reply. Each reply takes about ${n} times as long.`}</p>
    </Section>
  );
};

/**
 * 0.28: the context window ("how much of the conversation the model keeps in mind"). Auto sizes it to
 * free video memory; choosing a size by hand shows plainly whether it fits next to the model.
 */
const ContextControl: React.FC<{ settings: LotusSettings; onSettings: (p: Partial<LotusSettings>) => void; autoCtx: number }> = ({ settings: s, onSettings: set, autoCtx }) => {
  const [fit, setFit] = useState<FitNumbers | null>(null);
  const builtin = s.llmBackend === 'builtin';
  useEffect(() => {
    setFit(null);
    if (!builtin || !s.selectedModel) return;
    let live = true;
    void chatFit(s.selectedModel).then((f) => { if (live) setFit(f); }).catch(() => undefined);
    return () => { live = false; };
  }, [builtin, s.selectedModel]);
  const idx = Math.max(0, CONTEXT_STOPS.indexOf(nearestStop(s.contextWindow)));
  const ctx = CONTEXT_STOPS[idx];
  const v = builtin ? contextVerdict(fit, ctx) : null;
  return (
    <div className="mb-4">
      <div className="flex items-center justify-between gap-2 text-[12px] mb-1.5">
        <span>Context window</span>
        <Segmented<'auto' | 'set'> label="Context window" value={s.autoScale ? 'auto' : 'set'} onChange={(m) => set(m === 'auto' ? { autoScale: true } : { autoScale: false, contextWindow: nearestStop(autoCtx || s.contextWindow) })}
          options={[{ id: 'auto', label: 'Auto' }, { id: 'set', label: 'Choose' }]} />
      </div>
      {s.autoScale ? (
        <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">How much of the chat the model keeps in mind. Lotus sizes it to free video memory: now {contextWords(autoCtx)}.</p>
      ) : (<>
        <Slider label="Context window size" value={idx} min={0} max={CONTEXT_STOPS.length - 1} step={1} onChange={(i) => set({ contextWindow: CONTEXT_STOPS[Math.round(i)] })} />
        <div className="flex justify-between text-[11px] text-[var(--color-text-muted)] tabular-nums -mt-0.5" aria-hidden="true">{CONTEXT_STOPS.map((c) => <span key={c}>{Math.round(c / 1024)}K</span>)}</div>
        <p className="mt-1.5 text-[12px] tabular-nums">{contextWords(ctx)}</p>
        {v && <p role="status" className={cx('mt-1 text-[12px] leading-snug flex items-start gap-1.5', v.level === 'no' ? 'text-[var(--c-red)]' : v.level === 'tight' ? 'text-[var(--c-orange)]' : v.level === 'ok' ? 'text-[var(--c-green)]' : 'text-[var(--color-text-muted)]')}>
          {(v.level === 'no' || v.level === 'tight') && <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />}<span>{v.text}</span></p>}
        {!builtin && <p className="mt-1 text-[12px] text-[var(--color-text-muted)] leading-snug">The engine you chose decides what really fits; a size bigger than it allows is cut down there.</p>}
        {v?.level === 'no' && <button type="button" className="mt-1 text-[12px] font-medium text-[var(--color-accent-vibrant)]" onClick={() => set({ autoScale: true })}>Let Lotus choose</button>}
      </>)}
    </div>
  );
};

/**
 * 0.11.0: only the knobs people turn. The folded "Advanced" part is gone (system prompt → Assistant → Soul;
 * the raw request view was removed); stop sequences stay, and everything has room to breathe.
 */
const ParamsTab: React.FC<Pick<Props, 'settings' | 'onSettings'>> = ({ settings: s, onSettings: set }) => {
  const hw = useHardware();
  const [stopDraft, setStopDraft] = useState('');
  const addStop = () => { const v = stopDraft.replace(/\\n/g, '\n'); if (v && !s.stopSequences.includes(v)) set({ stopSequences: [...s.stopSequences, v] }); setStopDraft(''); };
  return (
    <div className="overflow-y-auto flex-1 [&_section]:py-4 [&_section>div:first-child]:mb-3">
      {canRethink(s.selectedModel) && <RethinkSection settings={s} onSettings={set} />}
      <Section title="Sampling" className="[&>div+div]:mb-4">
        <SliderField label="Temperature" value={s.temperature} min={0} max={2} step={0.05} onChange={(v) => set({ temperature: v })} format={(v) => v.toFixed(2)} />
        {temperatureWarning(s.temperature) && (
          <p role="status" className="-mt-2 mb-3 flex items-start gap-1.5 text-[12px] leading-snug text-[var(--c-orange)]">
            <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" />
            <span className="text-[var(--color-text-main)]">{temperatureWarning(s.temperature)} <button type="button" className="text-[var(--color-accent-vibrant)] font-medium" onClick={() => set({ temperature: DEFAULT_TEMPERATURE })}>Reset to 0.7</button></span>
          </p>
        )}
        <SliderField label="Top-P" value={s.topP} min={0.05} max={1} step={0.01} onChange={(v) => set({ topP: v })} format={(v) => v.toFixed(2)} />
        <SliderField label="Top-K" value={s.topK} min={1} max={200} step={1} onChange={(v) => set({ topK: v })} />
        <SliderField label="Frequency penalty" value={s.frequencyPenalty} min={0} max={2} step={0.05} onChange={(v) => set({ frequencyPenalty: v })} format={(v) => v.toFixed(2)} />
        <SliderField label="Presence penalty" value={s.presencePenalty} min={0} max={2} step={0.05} onChange={(v) => set({ presencePenalty: v })} format={(v) => v.toFixed(2)} />
      </Section>
      <Section title="Limits">
        <ContextControl settings={s} onSettings={set} autoCtx={hw.plan.numCtx} />
        <div className="flex items-center justify-between gap-3 text-[12px] mb-4"><span>Max reply length</span><Stepper label="Max reply tokens, 0 for no limit" value={s.maxTokens} min={0} max={32768} step={64} onChange={(v) => set({ maxTokens: v })} unit="tokens" /></div>
        <div className="flex items-center justify-between gap-3 text-[12px]">
          <span>Seed</span>
          <span className="inline-flex items-center gap-1.5">
            {s.seed === null ? <span className="text-[var(--color-text-muted)]">Random</span> : <Stepper label="Seed" value={s.seed} min={0} max={2 ** 31 - 1} step={1} onChange={(v) => set({ seed: v })} />}
            <IconBtn label="Pick a random seed and lock it" onClick={() => set({ seed: Math.floor(Math.random() * 2 ** 31) })}><Dices className="w-3.5 h-3.5" /></IconBtn>
            {s.seed !== null && <IconBtn label="Unlock seed" onClick={() => set({ seed: null })}><X className="w-3.5 h-3.5" /></IconBtn>}
          </span>
        </div>
      </Section>
      <Section title="Stop sequences" className="!py-4" hint="Generation stops when any of these appears. Use \n for a line break.">
        <div className="flex gap-2 mb-3"><TextInput value={stopDraft} onChange={(e) => setStopDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addStop(); }} placeholder="e.g. ###" aria-label="New stop sequence" /><Btn size="sm" onClick={addStop} disabled={!stopDraft}>Add</Btn></div>
        {s.stopSequences.length
          ? <div className="flex flex-wrap gap-2">{s.stopSequences.map((x) => <span key={x} className="inline-flex items-center gap-1 h-7 pl-2.5 pr-1 rounded-[6px] bg-[var(--hover)] text-[12px] font-mono">{x.replace(/\n/g, '\\n')}<IconBtn label={`Remove ${x}`} className="!w-5 !h-5" onClick={() => set({ stopSequences: s.stopSequences.filter((y) => y !== x) })}><X className="w-3 h-3" /></IconBtn></span>)}</div>
          : <p className="text-[12px] text-[var(--color-text-muted)]">None. The model stops when it's done.</p>}
      </Section>
    </div>
  );
};

/**
 * The chat's right panel, trimmed in session 16 ("cluttered and redundant"): it is closed by default,
 * and only shows the tabs that have something in them for this chat. Artifacts appear when a reply
 * has an HTML/SVG page to preview; Sources when the chat searched or source search is on.
 */
export const ChatInspector: React.FC<Props> = (p) => {
  const hasPreview = artifactsFrom(p.session.messages).some((a) => PREVIEWABLE.includes(a.lang));
  const hasSources = p.searchOn || p.session.messages.some((m) => m.tools?.length || m.sources?.length);
  const tabs = TABS.filter((t) => (t.id === 'artifacts' ? hasPreview : t.id === 'research' ? hasSources : true));
  const tab = tabs.some((t) => t.id === p.tab) ? p.tab : 'context';
  return (
  <InspectorPane label="Inspector">
    <div className="shrink-0 p-2 border-b border-[var(--sep)]">
      <div role="tablist" aria-label="Inspector" className="grid gap-0.5 p-0.5 rounded-[8px] bg-[var(--hover)]" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} title={t.label} onClick={() => p.onTab(t.id)}
            className={cx('h-7 inline-flex items-center justify-center gap-1 rounded-[6px] text-[12px] font-medium', tab === t.id ? 'bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),0_1px_2px_rgba(0,0,0,.12)]' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]')}>
            {t.icon}<span className="truncate">{t.label}</span>
          </button>
        ))}
      </div>
    </div>
    {tab === 'artifacts' && <ArtifactsTab messages={p.session.messages} focus={p.focusArtifact} />}
    {tab === 'context' && <ContextTab {...p} />}
    {tab === 'research' && <ResearchTab session={p.session} searchOn={p.searchOn} onToggleSearch={p.onToggleSearch} />}
    {tab === 'params' && <ParamsTab settings={p.settings} onSettings={p.onSettings} />}
  </InspectorPane>
  );
};
