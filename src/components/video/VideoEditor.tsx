// The Video page. 0.43: two views, like the other pages: Create (one typing box, like Images: say what
// the video is about and it is made here; Chat can plan one and start it after you say yes) and Edit
// (below).
//
// Edit (0.22): a video editor. Footage on the left, the preview and the timeline in the
// middle, and the tools on the right: presets (one-click recipes and the Video plugin's AI makers),
// trimming, captions, Shorts, auto edit, voiceover and music, and export.
//
// Everything mechanical (reading footage, captions from speech, finding Short moments, the first cut,
// the export) is done by the core itself (core/src/video/editService.ts) with FFmpeg and Whisper, so
// it works the same on every computer and doesn't depend on a chat model. The AI makers hand a job to
// Work, like the 0.21 page did. Each project keeps its files in Lotus Studio/Work/<project id>.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines, Captions, Clapperboard, Download, Film, FolderOpen, Image as ImageIcon, Loader2, Mic, Plus, Scissors, Search, Sparkles, Square, Upload, Wand2, X,
} from 'lucide-react';
import type { Work } from '../../work/store';
import type { LotusSettings } from '../../types/lotus';
import { agentAvailable, workArtifacts, type ArtifactInfo } from '../../lib/agent';
import { installEngine, jobFor, useBuiltins } from '../../lib/builtins';
import { useFileIntake } from '../../lib/fileDrop';
import { usePersisted, uid } from '../../lib/persist';
import { useStudio } from '../../voice/useStudio';
import { offerUndo } from '../common/Alerts';
import { addFile, copyFiles, getProject, listMedia, putProject, runJob, type JobEvent } from '../../video/editorApi';
import {
  PROJECTS_KEY, addClip, addExports, clock, fromEdit, loadProject, newProject, removeClip, splitAt, totalSeconds, upsertRef, type Cue, type Media, type Project, type ProjectRef,
} from '../../video/project';
import { applyLook, type Preset } from '../../video/presets';
import { Banner, Btn, Empty, IconBtn, cx } from '../common/ui';
import { InspectorPane, PaneBar, SidebarPane, groupByDate } from '../common/Pane';
import { usePanels } from '../../lib/panels';
import { Preview } from './Preview';
import { Timeline } from './Timeline';
import { CreateView } from './CreateView';
import { formFromProposal, type CreateForm } from '../../video/create';
import { useMakeLanding } from '../../video/useMakeLanding';
import type { VideoProposal } from '../../chat/videoProposal';
import { videoFamilyFor } from '../../models/videoModels';
import { AutoPanel, CaptionsPanel, EditPanel, ExportPanel, PresetsPanel, ShortsPanel, VoicePanel, type Ed } from './Panels';

type Tab = 'footage' | 'presets' | 'edit' | 'captions' | 'shorts' | 'auto' | 'voice' | 'export';
const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: 'footage', label: 'Footage', icon: <FolderOpen className="w-3.5 h-3.5" /> },
  { id: 'presets', label: 'Presets', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'edit', label: 'Edit', icon: <Scissors className="w-3.5 h-3.5" /> },
  { id: 'captions', label: 'Captions', icon: <Captions className="w-3.5 h-3.5" /> },
  { id: 'shorts', label: 'Shorts', icon: <Film className="w-3.5 h-3.5" /> },
  { id: 'auto', label: 'Auto edit', icon: <Wand2 className="w-3.5 h-3.5" /> },
  { id: 'voice', label: 'Voice', icon: <Mic className="w-3.5 h-3.5" /> },
  { id: 'export', label: 'Export', icon: <Download className="w-3.5 h-3.5" /> },
];
const ACCEPT = 'video/*,image/*,audio/*,.mkv,.mov,.m4a,.flac,.opus';
const MEDIA_RE = /\.(mp4|mov|mkv|webm|avi|m4v|gif|png|jpe?g|webp|bmp|wav|mp3|m4a|ogg|flac|opus|aac)$/i;

const isMedia = (m: Media | { file: string; error: string }): m is Media => !('error' in m);

interface Busy { label: string; detail?: string; fraction?: number; ctrl: AbortController }

type View = 'create' | 'edit';

export const VideoEditor: React.FC<{
  work: Work; settings: LotusSettings; onOpenWork: () => void; onOpenModels: () => void;
  /** 0.43: a video planned in Chat that the user said yes to: made in a new video here. */
  incoming?: VideoProposal | null; onIncomingUsed?: () => void;
  /** 0.43: plan a video with the assistant in Chat. */
  onPlanInChat?: (text: string) => void;
}> = ({ work, settings, onOpenWork, onOpenModels, incoming = null, onIncomingUsed, onPlanInChat }) => {
  const b = useBuiltins();
  const studio = useStudio();
  const [refs, setRefs] = usePersisted<ProjectRef[]>(PROJECTS_KEY, []);
  const [currentId, setCurrentId] = usePersisted<string | null>('lotus.video.current.v1', null);
  const [project, setProjectRaw] = useState<Project | null>(null);
  const [media, setMedia] = useState<Media[]>([]);
  /** The project whose footage list is loaded (videos made in Create land only after it, so the list can't overwrite them). */
  const [mediaFor, setMediaFor] = useState<string | null>(null);
  const [adding, setAdding] = useState<string[]>([]);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [proxyNonce, setProxyNonce] = useState(0);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = usePersisted<Tab>('lotus.video.tab.v1', 'footage');
  const [view, setView] = usePersisted<View>('lotus.video.view.v1', 'create');
  const [plan, setPlan] = useState<{ form: CreateForm; start: boolean; note?: string } | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const { right, setRight } = usePanels();
  const input = useRef<HTMLInputElement>(null);
  const live = agentAvailable();
  const projectId = project?.id ?? null;

  const ffmpeg = b.engines.find((e) => e.id === 'ffmpeg');
  const ffmpegOk = !!ffmpeg && (ffmpeg.installed || !!ffmpeg.note);
  const ffmpegJob = jobFor(b, 'engine:ffmpeg');
  const hears = b.engines.some((e) => e.id === 'sherpa' && e.installed) && b.models.some((m) => m.kind === 'dictation');
  const voices = useMemo(() => studio.options.filter((o) => o.ready).map((o) => ({ id: o.id, name: o.name, mine: o.mine })), [studio.options]);

  // ── The project: open, create, save ──────────────────────────────────────
  const open = useCallback(async (id: string) => {
    setPlaying(false); setT(0); setSelected(null); setError(null);
    const raw = await getProject(id).catch(() => null);
    const ref = refs.find((r) => r.id === id);
    const p = loadProject(raw, id);
    if (!raw && ref) p.title = ref.title;
    setProjectRaw(p);
    setCurrentId(id);
    setMediaFor(null);
    const list = await listMedia(id).catch((e) => { setError((e as Error).message); return []; });
    setMedia(list.filter(isMedia) as Media[]);
    setMediaFor(id);
  }, [refs, setCurrentId]);

  const create = useCallback(async (title = `Video ${new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })}`) => {
    const id = uid('video');
    const p = newProject(id, title);
    setRefs((l) => upsertRef(l, { id, title, updated: Date.now() }));
    await putProject(id, p).catch(() => undefined);
    setProjectRaw(p); setMedia([]); setMediaFor(id); setCurrentId(id); setT(0); setSelected(null); setView('create');
    return id;
  }, [setRefs, setCurrentId, setView]);

  useEffect(() => {
    if (!live || project || incoming) return;
    if (currentId) void open(currentId); else if (refs.length) void open(refs[0].id); else void create();
  }, [live]); // eslint-disable-line react-hooks/exhaustive-deps

  // Saved a moment after the last change.
  useEffect(() => {
    if (!project) return;
    const h = setTimeout(() => {
      void putProject(project.id, project).catch((e) => setError((e as Error).message));
      setRefs((l) => upsertRef(l, { id: project.id, title: project.title, updated: Date.now() }));
    }, 600);
    return () => clearTimeout(h);
  }, [project]); // eslint-disable-line react-hooks/exhaustive-deps

  const setProject = useCallback((fn: (p: Project) => Project, undo?: string) => {
    setProjectRaw((cur) => {
      if (!cur) return cur;
      const next = { ...fn(cur), updated: Date.now() };
      if (undo) offerUndo(undo, () => setProjectRaw(cur), () => undefined);
      return next;
    });
  }, []);

  // ── Footage ──────────────────────────────────────────────────────────────
  const prepare = useCallback(async (pid: string, list: Media[]) => {
    const vids = list.filter((m) => m.kind === 'video' && !m.proxy).map((m) => m.file);
    if (!vids.length) return;
    try {
      await runJob(pid, 'proxy', { files: vids }, (e: JobEvent) => setPreparing(e.state === 'running' ? (e.detail ?? 'Making preview copies') : null));
      setMedia((l) => l.map((m) => (vids.includes(m.file) ? { ...m, proxy: true } : m)));
      setProxyNonce((n) => n + 1);
    } catch { /* the preview falls back to the original file */ } finally { setPreparing(null); }
  }, []);
  useEffect(() => { if (projectId && media.some((m) => m.kind === 'video' && !m.proxy) && !preparing) void prepare(projectId, media); }, [projectId, media.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = useCallback(async (list: File[]): Promise<string[]> => {
    if (!projectId) return [];
    const ok = list.filter((f) => MEDIA_RE.test(f.name));
    if (ok.length < list.length) setError('Only videos, pictures and sound files can be added.');
    else setError(null);
    const names: string[] = [];
    for (const f of ok) {
      setAdding((a) => [...a, f.name]);
      try { names.push(await addFile(projectId, f)); } catch (e) { setError((e as Error).message); } finally { setAdding((a) => a.filter((x) => x !== f.name)); }
    }
    if (!names.length) return [];
    const got = (await listMedia(projectId, names).catch(() => [])).filter(isMedia) as Media[];
    setMedia((cur) => [...cur.filter((m) => !names.includes(m.file)), ...got]);
    // A first file goes straight onto an empty timeline, so the preview shows something at once
    // (not footage picked for Create: that becomes a new video first).
    if (viewRef.current === 'edit') setProject((p) => (p.clips.length ? p : got.filter((m) => m.kind !== 'audio').reduce((q, m) => addClip(q, m), p)));
    return got.map((m) => m.file);
  }, [projectId, setProject]);
  const viewRef = useRef(view);
  viewRef.current = view;
  const dragging = useFileIntake((f) => void addFiles(f), { enabled: live && !!projectId, paste: false });

  // 0.43: a video made in Create lands in the footage, and on the timeline when it is empty.
  const landed = useCallback(async (file: string) => {
    const pid = projectRef.current;
    if (!pid) return;
    const got = (await listMedia(pid, [file]).catch(() => [])).filter(isMedia) as Media[];
    if (projectRef.current !== pid) return;
    setMedia((cur) => [...cur.filter((m) => m.file !== file), ...got]);
    setProject((p) => (p.clips.length ? p : got.reduce((q, m) => addClip(q, m), p)));
  }, [setProject]);
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  useMakeLanding(project && mediaFor === project.id ? project : null, work, setProject, landed);

  // 0.43: a plan from Chat becomes a new video, made in Create.
  useEffect(() => {
    if (!incoming || !live) return;
    const canFilm = b.machine ? !!videoFamilyFor(b.machine, 'words') : true;
    const form = formFromProposal(incoming, { canFilm, voices: voices.map((v) => ({ id: v.id, name: v.name })) });
    const note = incoming.kind === 'film' && form.kind !== 'film' ? 'This computer’s graphics card can’t film AI footage, so each scene gets a picture that moves instead.' : undefined;
    onIncomingUsed?.();
    // An empty video (nothing added, nothing made) is used as it is, so plans don't leave empty videos behind.
    const empty = project && !project.clips.length && !media.length && !project.makes?.length;
    if (empty) { setProject((p) => ({ ...p, title: incoming.title })); setView('create'); setPlan({ form, start: true, note }); return; }
    void create(incoming.title).then(() => { setView('create'); setPlan({ form, start: true, note }); });
  }, [incoming, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const bringIn = async (fromId: string, file: string) => {
    if (!projectId) return;
    try {
      const [name] = await copyFiles(fromId, projectId, [file]);
      if (!name) return;
      const got = (await listMedia(projectId, [name])).filter(isMedia) as Media[];
      setMedia((cur) => [...cur.filter((m) => m.file !== name), ...got]);
    } catch (e) { setError((e as Error).message); }
  };

  // ── Jobs ─────────────────────────────────────────────────────────────────
  const run = useCallback(async <T,>(op: string, args: Record<string, unknown>, label: string): Promise<T | null> => {
    if (!projectId) return null;
    const ctrl = new AbortController();
    setBusy({ label, ctrl }); setError(null);
    try {
      return await runJob<T>(projectId, op, args, (e) => setBusy((cur) => (cur ? { ...cur, detail: e.detail, fraction: e.fraction } : cur)), ctrl.signal);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
      return null;
    } finally { setBusy(null); }
  }, [projectId]);

  const writeCaptions = useCallback(async () => {
    if (!project) return;
    const withSound = media.filter((m) => m.hasAudio && m.kind === 'video').map((m) => m.file);
    const r = await run<{ cues: Cue[] }>('captions', { clips: project.clips, withSound: hears ? withSound : [], voiceover: project.voice?.file }, 'Writing captions');
    if (r) { setProject((p) => ({ ...p, cues: r.cues }), 'Captions written'); if (!r.cues.length) setError('No speech was heard in these clips.'); }
  }, [project, media, hears, run, setProject]);

  const recipe = async (preset: Preset) => {
    if (!project) return;
    setProject((p) => applyLook(p, preset), `${preset.title} look applied`);
    for (const step of preset.steps ?? []) {
      if (step === 'shorts') { setTab('shorts'); return; }
      if (step === 'tighten' || step === 'highlights') {
        const footage = (project.clips.length ? [...new Set(project.clips.map((c) => c.file))] : media.filter((m) => m.kind !== 'audio').map((m) => m.file));
        if (!footage.length) { setError('Add some footage first, then pick the preset again.'); return; }
        const r = await run<{ clips: { file: string; from: number; to: number }[] }>('autoedit', { files: footage, mode: step, seconds: preset.seconds ?? 0 }, step === 'tighten' ? 'Cutting out the pauses' : 'Picking the best bits');
        if (!r) return;
        if (r.clips.length) setProject((p) => fromEdit(p, r.clips));
      }
      if (step === 'captions') {
        if (!hears) { setTab('captions'); return; }
        // Captions are written from the timeline as it is after the steps above.
        await new Promise((res) => setTimeout(res, 50));
        setTab('captions');
        await writeCaptionsRef.current?.();
      }
    }
  };
  const writeCaptionsRef = useRef(writeCaptions);
  writeCaptionsRef.current = writeCaptions;

  // ── Playback and keys ────────────────────────────────────────────────────
  const total = project ? totalSeconds(project) : 0;
  const togglePlay = useCallback(() => { if (!project?.clips.length) return; setPlaying((p) => { if (!p && t >= total - 0.05) setT(0); return !p; }); }, [project, t, total]);
  const split = useCallback(() => setProject((p) => splitAt(p, t), 'Clip split'), [t, setProject]);
  const remove = useCallback(() => { if (selected) { setProject((p) => removeClip(p, selected), 'Clip removed'); setSelected(null); } }, [selected, setProject]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      else if (e.key === 's' || e.key === 'S') split();
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) remove();
      else if (e.key === 'ArrowLeft') setT((x) => Math.max(0, x - (e.shiftKey ? 1 : 1 / 30)));
      else if (e.key === 'ArrowRight') setT((x) => Math.min(total, x + (e.shiftKey ? 1 : 1 / 30)));
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [togglePlay, split, remove, selected, total]);
  useEffect(() => { if (t > total) setT(total); }, [total]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!live) return <div className="flex-1 flex items-center justify-center bg-[var(--color-bg-panel)]"><Empty icon={<Clapperboard className="w-6 h-6" />} title="Video editing runs in the Lotus app" body="Open Lotus on your computer to edit videos: it uses FFmpeg and your graphics card." /></div>;
  if (!project) return <div className="flex-1 flex items-center justify-center bg-[var(--color-bg-panel)] text-[13px] text-[var(--color-text-muted)]"><Loader2 className="w-4 h-4 animate-spin mr-2" />Opening your project…</div>;

  const ed: Ed = {
    projectId: project.id, project, media, t, selected, settings, set: setProject, run, busy: busy?.label ?? null, hears, voices,
    seek: (x) => { setPlaying(false); setT(x); }, select: setSelected, openModels: onOpenModels,
  };
  const made = (files: string[]) => { setProject((p) => addExports(p, files)); setTab('export'); };
  const openWorkAt = (id: string) => { work.setActiveId(id); onOpenWork(); };

  // 0.43: laid out like the other pages: your videos on the left (New Video, search, the list), the work in
  // the middle with Create and Edit at the top, and in Edit the tools in the right panel (hidden with the
  // title bar's right-panel button, like every page's inspector).
  const needle = q.trim().toLowerCase();
  const shown = refs.filter((r) => !needle || r.title.toLowerCase().includes(needle));
  const groups = groupByDate(shown.map((r) => ({ ...r, ts: r.updated })));
  const makingHere = (project.makes ?? []).filter((m) => !m.state).length;
  return (
    <div className="flex-1 min-h-0 flex bg-[var(--color-bg-panel)] overflow-hidden">
      <SidebarPane label="Videos" className={cx(dragging && 'bg-[var(--color-accent-pastel)]')}>
        <div className="p-3 space-y-2">
          <Btn variant="primary" className="w-full" icon={<Plus className="w-3.5 h-3.5" />}
            onClick={() => { if (!project.clips.length && !media.length && !project.makes?.length) setView('create'); else void create(); }}>New Video</Btn>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--color-text-muted)]" aria-hidden="true" />
            <input type="search" data-page-search value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search videos"
              className="w-full h-7 pl-8 pr-2 rounded-[6px] bg-[var(--hover)] text-[13px] placeholder:text-[var(--color-text-muted)] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]" />
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2 space-y-3" aria-label="Your videos">
          {groups.map((g) => (
            <div key={g.label}>
              <h3 className="px-1.5 mb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">{g.label}</h3>
              <div className="space-y-0.5">
                {g.items.map((r) => (
                  <button key={r.id} type="button" aria-current={r.id === project.id ? 'true' : undefined} onClick={() => { if (r.id !== project.id) void open(r.id); }}
                    className={cx('w-full flex items-center gap-2 px-2.5 h-8 rounded-[8px] text-left text-[13px] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]',
                      r.id === project.id ? 'bg-[var(--pressed)] font-medium' : 'hover:bg-[var(--hover)]')}>
                    <Clapperboard className="w-3.5 h-3.5 shrink-0 text-[var(--color-text-muted)]" aria-hidden="true" />
                    <span className="flex-1 truncate">{r.id === project.id ? project.title : r.title}</span>
                    {r.id === project.id && makingHere > 0 && <Loader2 className="w-3 h-3 animate-spin text-[var(--color-accent-vibrant)] shrink-0" aria-label="Being made" />}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {!shown.length && <p className="px-2.5 py-2 text-[13px] text-[var(--color-text-muted)]">{needle ? `No video matches “${q.trim()}”.` : 'No videos yet.'}</p>}
        </div>
      </SidebarPane>

      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        <PaneBar>
          <input value={project.title} onChange={(e) => setProject((p) => ({ ...p, title: e.target.value.slice(0, 80) }))} aria-label="Project name"
            className="text-[14px] font-semibold bg-transparent rounded-[6px] px-1.5 h-7 min-w-0 w-[220px] hover:bg-[var(--hover)] focus:bg-[var(--color-bg-card)] outline-none focus-visible:outline-[2px] focus-visible:outline-[var(--ring)]" />
          <span className="flex-1" />
          <div role="tablist" aria-label="Create or edit" className="flex gap-0.5 p-0.5 rounded-[8px] bg-[var(--hover)]">
            {([['create', 'Create', <Sparkles key="i" className="w-3.5 h-3.5" />], ['edit', 'Edit', <Scissors key="i" className="w-3.5 h-3.5" />]] as const).map(([id, label, icon]) => (
              <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)}
                className={cx('h-7 px-3 rounded-[6px] inline-flex items-center gap-1.5 text-[13px] font-medium focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]',
                  view === id ? 'bg-[var(--color-bg-card)] text-[var(--color-text-main)] shadow-[0_0_0_0.5px_var(--sep),0_1px_2px_rgba(0,0,0,.12)]' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]')}>
                {icon}{label}{id === 'create' && makingHere > 0 && <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-accent-fill)]" aria-label={`${makingHere} being made`} />}
              </button>
            ))}
          </div>
          <span className="flex-1" />
          <div className="w-[220px] flex justify-end items-center gap-2 min-w-0">
            {view === 'edit' && (busy ? (
              <div className="flex items-center gap-2 min-w-0" role="status" aria-live="polite">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--color-accent-vibrant)] shrink-0" />
                <span className="text-[12px] truncate" title={busy.detail}><span className="font-medium">{busy.label}</span>{typeof busy.fraction === 'number' ? ` · ${Math.round(busy.fraction * 100)}%` : ''}</span>
                <Btn size="sm" icon={<Square className="w-3 h-3" />} onClick={() => busy.ctrl.abort()}>Stop</Btn>
              </div>
            ) : (
              <>
                {preparing && <span className="text-[12px] text-[var(--color-text-muted)] flex items-center gap-1.5 min-w-0 truncate" title={preparing}><Loader2 className="w-3 h-3 animate-spin shrink-0" />Preparing</span>}
                <Btn size="sm" variant="primary" icon={<Download className="w-3 h-3" />} disabled={!project.clips.length} onClick={() => { setTab('export'); setRight(true); }}>Export</Btn>
              </>
            ))}
          </div>
        </PaneBar>
        {view === 'create' ? (
          <CreateView project={project} media={media} work={work} settings={settings} setProject={setProject} addFiles={addFiles}
            incoming={plan} onIncomingUsed={() => setPlan(null)} onEdit={() => setView('edit')} onOpenWork={openWorkAt} onOpenModels={onOpenModels} onPlanInChat={onPlanInChat} />
        ) : (<>
          {!ffmpegOk && (
            <Banner tone="warn" className="mx-4 mt-3" action={ffmpegJob?.state === 'running' ? <span className="text-[12px]">{ffmpegJob.step}…</span> : <Btn size="sm" variant="primary" icon={<Download className="w-3 h-3" />} onClick={() => void installEngine('ffmpeg')}>Install FFmpeg</Btn>}>
              The video editor needs FFmpeg, a free video tool (a one-time download of about 165 MB).
            </Banner>
          )}
          {error && <Banner tone="warn" className="mx-4 mt-3" action={<IconBtn label="Dismiss" onClick={() => setError(null)}><X className="w-3.5 h-3.5" /></IconBtn>}>{error}</Banner>}
          {!project.clips.length && !media.length ? (
            <div className="flex-1 min-h-0 flex items-center justify-center">
              <Empty icon={<Scissors className="w-6 h-6" />} title="Nothing to edit yet"
                body="Make a video in Create, or drop your own videos, pictures and music here to cut them together."
                action={<>
                  <Btn variant="primary" icon={<Sparkles className="w-3.5 h-3.5" />} onClick={() => setView('create')}>Make a Video</Btn>
                  <Btn icon={<Upload className="w-3.5 h-3.5" />} disabled={!ffmpegOk} onClick={() => input.current?.click()}>Add Footage</Btn>
                </>} />
            </div>
          ) : (
            <main className="flex-1 min-h-0 min-w-0 flex flex-col">
              <Preview project={project} media={media} projectId={project.id} t={t} playing={playing} proxyNonce={proxyNonce} onTime={setT} onStop={() => setPlaying(false)} />
              <Timeline project={project} media={media} t={t} playing={playing} selected={selected}
                onSeek={(x) => { setPlaying(false); setT(x); }} onPlay={togglePlay} onSelect={(id) => { setSelected(id); if (id && tab !== 'edit' && tab !== 'captions') setTab('edit'); }}
                onChange={(p) => setProject(() => p)} onSplit={split} onRemove={remove}
                onDropFile={(file, at) => { const m = media.find((x) => x.file === file); if (m) setProject((p) => addClip(p, m, at)); }} />
            </main>
          )}
        </>)}
        <input ref={input} type="file" hidden multiple accept={ACCEPT} onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
      </div>

      {/* Tools: the page's right panel, with the same segmented tabs as the Images inspector. */}
      {view === 'edit' && (
      <InspectorPane label="Tools" className="w-[340px]">
          <div className="shrink-0 p-2 border-b border-[var(--sep)]">
            <div role="tablist" aria-label="Tools" className="grid grid-cols-4 gap-0.5 p-0.5 rounded-[8px] bg-[var(--hover)]">
              {TABS.map((x) => (
                <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} onClick={() => setTab(x.id)}
                  className={cx('h-11 rounded-[6px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]',
                    tab === x.id ? 'bg-[var(--color-bg-card)] text-[var(--color-text-main)] shadow-[0_0_0_0.5px_var(--sep),0_1px_2px_rgba(0,0,0,.12)]' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]')}>
                  {x.icon}{x.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-3">
            {tab === 'footage' && (
              <div className="space-y-1" aria-label="Footage">
                <div className="flex items-center gap-2 pb-1">
                  <p className="flex-1 text-[12px] text-[var(--color-text-muted)] leading-snug">Drag onto the timeline, or press +.</p>
                  <Btn size="sm" icon={<Upload className="w-3 h-3" />} onClick={() => input.current?.click()} disabled={!ffmpegOk}>Add</Btn>
                </div>
                {!media.length && !adding.length && (
                  <button type="button" onClick={() => input.current?.click()} className="w-full rounded-[10px] border border-dashed border-[var(--sep)] p-4 text-center text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--hover)]">
                    <Upload className="w-4 h-4 mx-auto mb-1.5" />Drop videos, pictures and music here, or click to choose. Any size.
                  </button>
                )}
                {adding.map((n) => <div key={n} className="flex items-center gap-2 p-1.5 text-[12px] text-[var(--color-text-muted)]"><Loader2 className="w-3.5 h-3.5 animate-spin" /><span className="truncate">Adding {n}…</span></div>)}
                {media.filter((m) => !project.exports.includes(m.file)).map((m) => (
                  <div key={m.file} draggable={m.kind !== 'audio'} onDragStart={(e) => { e.dataTransfer.setData('application/x-lotus-media', m.file); e.dataTransfer.effectAllowed = 'copy'; }}
                    className="group flex items-center gap-2 p-1 rounded-[8px] hover:bg-[var(--hover)]" title={m.kind === 'audio' ? 'Use it as music' : 'Drag onto the timeline, or press +'}>
                    <span className="w-14 h-9 rounded-[5px] overflow-hidden bg-[var(--hover)] shrink-0 inline-flex items-center justify-center text-[var(--color-text-muted)]">
                      {m.thumb ? <img src={m.thumb} alt="" className="w-full h-full object-cover" /> : m.kind === 'audio' ? <AudioLines className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
                    </span>
                    <span className="flex-1 min-w-0"><span className="block text-[12px] truncate">{m.file}</span>
                      <span className="block text-[11px] text-[var(--color-text-muted)]">{m.kind === 'picture' ? 'Picture' : `${m.kind === 'audio' ? 'Sound · ' : ''}${clock(m.duration)}`}{m.kind === 'video' && !m.hasAudio ? ' · no sound' : ''}{(project.makes ?? []).some((x) => x.file === m.file) ? ' · made in Create' : ''}</span></span>
                    {m.kind === 'audio'
                      ? <IconBtn label={`Use ${m.file} as music`} onClick={() => setProject((p) => ({ ...p, music: m.file }), 'Music added')} active={project.music === m.file}><AudioLines className="w-3.5 h-3.5" /></IconBtn>
                      : <IconBtn label={`Add ${m.file} to the timeline`} onClick={() => setProject((p) => addClip(p, m))}><Plus className="w-3.5 h-3.5" /></IconBtn>}
                  </div>
                ))}
                <FromWork work={work} skip={(project.makes ?? []).map((x) => x.workId)} onBring={bringIn} onOpenWork={onOpenWork} />
              </div>
            )}
            {tab === 'presets' && <PresetsPanel ed={ed} onRecipe={(p) => void recipe(p)} onCreate={() => setView('create')} />}
            {tab === 'edit' && <EditPanel ed={ed} />}
            {tab === 'captions' && <CaptionsPanel ed={ed} onWrite={() => void writeCaptions()} />}
            {tab === 'shorts' && <ShortsPanel ed={ed} onMade={made} />}
            {tab === 'auto' && <AutoPanel ed={ed} />}
            {tab === 'voice' && <VoicePanel ed={ed} />}
            {tab === 'export' && <ExportPanel ed={ed} onMade={(f) => setProject((p) => addExports(p, f))} />}
          </div>
      </InspectorPane>
      )}
    </div>
  );
};

/** Videos the Work jobs made (the AI presets), to bring into this project. */
const FromWork: React.FC<{ work: Work; skip: string[]; onBring: (workId: string, file: string) => Promise<void>; onOpenWork: () => void }> = ({ work, skip, onBring, onOpenWork }) => {
  const [found, setFound] = useState<{ workId: string; a: ArtifactInfo }[]>([]);
  const [done, setDone] = useState<string[]>([]);
  // Jobs this video's Create made are already in its footage.
  const ids = useMemo(() => work.items.filter((w) => w.messages.length && !skip.includes(w.id)).slice(0, 30).map((w) => w.id).join(','), [work.items, skip.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    void Promise.all(ids.split(',').filter(Boolean).map(async (workId) => (await workArtifacts(workId).catch(() => [] as ArtifactInfo[])).filter((a) => a.kind === 'video').map((a) => ({ workId, a }))))
      .then((r) => { if (live) setFound(r.flat().sort((p, q) => q.a.updated - p.a.updated).slice(0, 12)); });
    return () => { live = false; };
  }, [ids, work.runningIds.length]);
  if (!found.length) return null;
  return (
    <div className="pt-3">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)] px-1 mb-1">Made in Work</h3>
      {found.map(({ workId, a }) => {
        const key = `${workId}/${a.file}`;
        return (
          <div key={key} className="flex items-center gap-2 p-1 rounded-[8px] hover:bg-[var(--hover)]">
            <Clapperboard className="w-3.5 h-3.5 text-[var(--color-accent-vibrant)] shrink-0 ml-1" />
            <button type="button" className="flex-1 min-w-0 text-left text-[12px] truncate hover:underline" onClick={() => { work.setActiveId(workId); onOpenWork(); }}>{a.title}</button>
            <Btn size="sm" variant="ghost" disabled={done.includes(key)} onClick={() => void onBring(workId, a.file).then(() => setDone((d) => [...d, key]))}>{done.includes(key) ? 'Added' : 'Bring in'}</Btn>
          </div>
        );
      })}
    </div>
  );
};
