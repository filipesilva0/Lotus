// The Video page's Create view (0.43): make a new video with one typing box, like Images.
//
// Say what the video is about, pick how it is made (filmed by AI, a picture per scene, your pictures,
// a picture brought to life, or a voiceover for your video), the length, the shape and the voice, and
// press Make. Scenes can be written here or planned in Chat (Chat's "Make it now?" card opens this view
// with the plan). The job runs in Work, but its progress shows here, and the finished video lands in
// this video's footage and on its timeline by itself, ready for the editor.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Boxes, Check, ChevronDown, Clapperboard, Download, Film, Image as ImageIcon, ListOrdered, Loader2, MessageSquare, Mic, Plus, RotateCcw, Scissors, Sparkles, Square, Timer, Trash2, Wand2, X,
} from 'lucide-react';
import type { Work } from '../../work/store';
import { agentAvailable } from '../../lib/agent';
import { installEngine, installModel, jobFor, useBuiltins } from '../../lib/builtins';
import { LIBRARY, entryById } from '../../models/library';
import { aboutTime, canDo, pickVideoModel, planVideo, videoFamilyFor, type VideoNeed } from '../../models/videoModels';
import { useStudio } from '../../voice/useStudio';
import { videoRequest, videoSummary, type VideoShape } from '../../work/videoBrief';
import { copyFiles, previewUrl } from '../../video/editorApi';
import {
  KINDS, LENGTHS, PLACEHOLDER, blankForm, briefFor, defaultKind, kindById, makeStatus, missingFiles, since, type CreateForm, type CreateKind, type Make,
} from '../../video/create';
import type { Media, Project } from '../../video/project';
import type { LotusSettings } from '../../types/lotus';
import { Btn, IconBtn, TextInput, cx } from '../common/ui';
import { MenuItem, Popover } from '../common/Pane';
import { ModeButton, PickerButton, PromptDock, PromptNotice, PromptRow, PromptShell, PromptText, SendButton, TrayButton, TrayNote, TrayRow, VramMeter } from '../common/PromptBox';
import { Starters } from '../common/Starters';
import type { StarterGroup } from '../../data/starters';

const SHAPES: { id: VideoShape; label: string; hint: string }[] = [
  { id: '16:9', label: 'Wide 16:9', hint: 'YouTube, a screen' },
  { id: '9:16', label: 'Tall 9:16', hint: 'Shorts, Reels, TikTok' },
  { id: '1:1', label: 'Square 1:1', hint: 'Feeds' },
];

/** Ready-made ideas for an empty page; a click fills the box (nothing is made). */
const VIDEO_STARTERS: (StarterGroup & { shape?: VideoShape })[] = [
  { id: 'social', label: 'Social', shape: '9:16', items: [
    { title: 'Product Teaser', text: 'A 15-second teaser for a new handmade candle: close-ups of the flame, wax melting, cosy evening light, ends on the name.' },
    { title: 'Tip of the Day', text: 'One quick tip in 20 seconds: how to keep your desk tidy, upbeat and friendly, a clear hook in the first line.' },
    { title: 'Behind the Scenes', text: 'Behind the scenes of a small bakery at 5 a.m.: dough, ovens, the first loaves, warm light, calm voice.' },
  ] },
  { id: 'explain', label: 'Explain', items: [
    { title: 'How It Works', text: 'Explain how solar panels turn sunlight into electricity, simply, for someone who has never thought about it.' },
    { title: 'Three Steps', text: 'Three stretches for back pain after a day at the desk, calm and clear, one stretch per scene.' },
    { title: 'Quick History', text: 'The story of the bicycle in 45 seconds, from the first wooden ones to today.' },
  ] },
  { id: 'story', label: 'Stories', items: [
    { title: 'Bedtime Story', text: 'A gentle bedtime story about a small fox who is afraid of the dark and makes friends with the moon, soft painted style.' },
    { title: 'Short Film', text: 'A lonely robot finds a flower growing in a scrapyard and takes care of it, cinematic, no words until the last line.' },
    { title: 'Travel Memory', text: 'A summer road trip along the coast: cliffs, a small café, the sea at sunset, warm and nostalgic.' },
  ] },
  { id: 'business', label: 'Business', shape: '16:9', items: [
    { title: 'Welcome Video', text: 'A friendly 30-second welcome for new patients of a physiotherapy clinic: who we are, what to expect at the first visit.' },
    { title: 'Event Invite', text: 'An invite to a community open day on Saturday: music, food stalls and games for kids, cheerful.' },
    { title: 'Ad', text: 'A 15-second ad for a reusable water bottle: keeps drinks cold all day, made to last, ends on the brand name.' },
  ] },
];

const KIND_ICON: Record<CreateKind, React.ReactNode> = {
  film: <Clapperboard className="w-4 h-4" />, idea: <Sparkles className="w-4 h-4" />, pictures: <ImageIcon className="w-4 h-4" />, animate: <Wand2 className="w-4 h-4" />, narrate: <Mic className="w-4 h-4" />,
};

interface Props {
  project: Project;
  media: Media[];
  work: Work;
  settings: LotusSettings;
  setProject: (fn: (p: Project) => Project, undo?: string) => void;
  /** Uploads files into this video's folder; returns their names there. */
  addFiles: (files: File[]) => Promise<string[]>;
  /** A plan from Chat, to start with. */
  incoming: { form: CreateForm; start: boolean; note?: string } | null;
  onIncomingUsed: () => void;
  onEdit: () => void;
  onOpenWork: (workId: string) => void;
  onOpenModels: () => void;
  onPlanInChat?: (text: string) => void;
}

export const CreateView: React.FC<Props> = ({ project, media, work, settings, setProject, addFiles, incoming, onIncomingUsed, onEdit, onOpenWork, onOpenModels, onPlanInChat }) => {
  const b = useBuiltins();
  const studio = useStudio();
  const voices = useMemo(() => studio.options.filter((o) => o.ready), [studio.options]);

  // ── What this computer can do ────────────────────────────────────────────
  const canFilmHere = !!b.machine && !!videoFamilyFor(b.machine, 'words');
  const [form, setForm] = useState<CreateForm>(() => ({ ...blankForm(project.aspect === '9:16' || project.aspect === '1:1' ? project.aspect : '16:9'), kind: 'idea' }));
  const touched = useRef(false);
  const set = (p: Partial<CreateForm>) => { touched.current = true; setForm((f) => ({ ...f, ...p })); };
  // The best kind for this card, once Lotus knows the card (unless you already picked one).
  useEffect(() => { if (b.machine && !touched.current) setForm((f) => ({ ...f, kind: defaultKind(canFilmHere) })); }, [b.machine, canFilmHere]);

  const ffmpegOk = b.engines.some((e) => e.id === 'ffmpeg' && (e.installed || !!e.note));
  const sdOk = b.engines.some((e) => e.id === 'sd' && e.installed);
  const imageOk = sdOk || settings.imageEngine === 'comfyui';
  const pictures = media.filter((m) => m.kind === 'picture');
  const character = form.kind === 'film' ? form.files.find((f) => pictures.some((p) => p.file === f)) : undefined;
  const need: VideoNeed = form.kind === 'animate' ? 'picture' : form.kind === 'film' && character ? 'character' : 'words';
  const best = b.machine ? videoFamilyFor(b.machine, need) : null;
  const videoModels = b.models.flatMap((m) => { const v = m.entryId ? entryById(m.entryId)?.video : undefined; return v ? [{ id: m.id, title: m.title, family: v.family }] : []; });
  const usable = b.machine ? pickVideoModel(videoModels, b.machine, need) : null;
  const usableCan = !!usable && canDo(usable.family, need);
  const suggested = best ? LIBRARY.find((e) => e.video?.family === best) : undefined;
  const videoJob = suggested ? jobFor(b, `model:${suggested.id}`) : undefined;
  const sdJob = jobFor(b, 'engine:sd');
  const ffJob = jobFor(b, 'engine:ffmpeg');
  const aiReady = !!usable && sdOk;
  const plan = b.machine && (usable || best) ? planVideo((usable?.family ?? best)!, b.machine, { seconds: form.kind === 'animate' ? undefined : form.seconds, aspect: form.shape, quality: form.quality }) : null;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const getVideoModel = async () => {
    if (!suggested) return;
    try { if (!sdOk && !sdJob) await installEngine('sd'); await installModel(suggested.id); } catch (e) { setError((e as Error).message); }
  };

  /** What stops this video from being made, with the one thing to press about it. */
  const blockers: { text: string; action?: React.ReactNode }[] = [];
  if (!agentAvailable()) blockers.push({ text: 'Making videos runs in the Lotus app on your computer.' });
  if (!ffmpegOk) blockers.push({ text: ffJob?.state === 'running' ? `Getting FFmpeg… ${ffJob.step}` : 'Videos are put together with FFmpeg, a free video tool (a one-time download of about 165 MB).',
    action: ffJob?.state === 'running' ? undefined : <Btn size="sm" variant="primary" icon={<Download className="w-3 h-3" />} onClick={() => void installEngine('ffmpeg')}>Get FFmpeg</Btn> });
  if (form.kind !== 'animate' && !voices.length) blockers.push({ text: 'The voiceover needs a voice. Kokoro is small and free.', action: <Btn size="sm" onClick={onOpenModels}>Get a Voice</Btn> });
  if (form.kind === 'idea' && !imageOk) blockers.push({ text: 'A picture per scene needs an image model.', action: <Btn size="sm" onClick={onOpenModels}>Get One</Btn> });
  if (form.kind === 'film' && !aiReady) {
    if (!b.loaded || !b.machine) blockers.push({ text: 'Checking what this graphics card can film…' });
    else if (!suggested) blockers.push({ text: 'This computer’s graphics card can’t film AI footage. “A picture per scene” works here instead.', action: <Btn size="sm" onClick={() => set({ kind: 'idea' })}>Use Pictures</Btn> });
    else blockers.push({ text: videoJob?.state === 'running' ? `Getting ${suggested.title}… ${videoJob.step}` : `Filming needs ${suggested.title}, picked for this graphics card (${suggested.diskGb} GB, once).`,
      action: videoJob?.state === 'running' ? undefined : <Btn size="sm" variant="primary" icon={<Download className="w-3 h-3" />} onClick={() => void getVideoModel()}>Get It</Btn> });
  }
  const filesProblem = missingFiles(form);
  const blocked = blockers.length > 0;

  // ── Footage for this video (pictures, a picture, a video) ────────────────
  const fileInput = useRef<HTMLInputElement>(null);
  const kind = kindById(form.kind);
  const accept = kind.needs === 'video' ? 'video/*,.mkv,.mov' : 'image/*';
  const fits = (m: Media) => (kind.needs === 'video' ? m.kind === 'video' : m.kind === 'picture');
  const takesFiles = !!kind.needs || form.kind === 'film';
  const one = kind.needs === 'video' || kind.needs === 'picture' || form.kind === 'film';
  const pick = (file: string) => set({ files: one ? (form.files.includes(file) ? [] : [file]) : form.files.includes(file) ? form.files.filter((x) => x !== file) : [...form.files, file] });
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    const names = await addFiles(Array.from(list)).catch((e) => { setError((e as Error).message); return [] as string[]; });
    if (names.length) set({ files: one ? names.slice(-1) : [...form.files, ...names] });
  };
  // Footage that no longer fits the kind is dropped from the box.
  useEffect(() => { setForm((f) => ({ ...f, files: f.files.filter((x) => media.some((m) => m.file === x && fits(m))) })); }, [form.kind, media.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Make it ──────────────────────────────────────────────────────────────
  const [starting, setStarting] = useState(false);
  const make = async (f: CreateForm = form) => {
    if (starting || blocked || missingFiles(f)) return;
    setStarting(true); setError(null);
    try {
      const id = work.newWork();
      const names = f.files.length ? await copyFiles(project.id, id, f.files) : [];
      const isChar = f.kind === 'film' && names.length > 0;
      const v = f.voice === 'auto' ? null : voices.find((o) => o.id === f.voice) ?? null;
      const brief = briefFor(f, isChar ? [] : names, v ? { id: v.id, name: v.name } : null, isChar ? names[0] : undefined);
      const title = (f.about.trim().split(/[.!?\n]/)[0] || f.scenes[0]?.say || kindById(f.kind).label).slice(0, 60);
      const m: Make = { workId: id, title, kind: f.kind, shape: f.shape, started: Date.now(), inputs: names };
      setProject((p) => ({ ...p, makes: [m, ...(p.makes ?? [])] }));
      void work.send(videoRequest(brief), id, [], undefined, videoSummary(brief)).catch((e) => setError((e as Error).message));
      setForm((x) => ({ ...x, about: '', scenes: [], files: [] }));
      setNotice(null);
      setScenesOpen(false);
    } catch (e) { setError((e as Error).message); } finally { setStarting(false); }
  };

  // A plan from Chat: fill the box, and start it once Lotus knows this computer can.
  const [waitingPlan, setWaitingPlan] = useState<CreateForm | null>(null);
  useEffect(() => {
    if (!incoming) return;
    touched.current = true;
    setForm(incoming.form);
    setScenesOpen(incoming.form.scenes.length > 0);
    if (incoming.start) setWaitingPlan(incoming.form);
    setNotice(incoming.note ?? null);
    onIncomingUsed();
  }, [incoming]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!waitingPlan || !b.loaded || (form.kind === 'film' && !b.machine)) return;
    setWaitingPlan(null);
    if (!blocked && !missingFiles(form)) void make(form);
    else setNotice((n) => `${n ? `${n} ` : ''}Your plan from Chat is ready below. Once Lotus has what it needs, press Make.`);
  }, [waitingPlan, b.loaded, b.machine, blocked]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Scenes ───────────────────────────────────────────────────────────────
  const [scenesOpen, setScenesOpen] = useState(false);
  const scenesShown = form.kind !== 'animate' && form.kind !== 'narrate';
  const setScene = (i: number, p: Partial<{ say: string; show: string }>) => set({ scenes: form.scenes.map((s, k) => (k === i ? { ...s, ...p } : s)) });

  const makes = project.makes ?? [];
  const onKey = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void make(); } };
  const status = form.kind === 'film' || (form.kind === 'animate' && aiReady && usableCan)
    ? plan ? `${form.quality === 'draft' ? 'Quick draft' : 'Full quality'} · ${aboutTime(plan.minutes)} on this card` : ''
    : form.kind === 'animate' ? 'Slow zoom (no AI motion on this card)' : form.kind === 'narrate' ? 'Voiceover for your video' : 'A few minutes';
  const placeholder = form.scenes.length && scenesShown ? 'Anything else? The style, the feel, who it is for… (optional)' : PLACEHOLDER[form.kind];

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto">
        {makes.length ? (
          <div className="max-w-[760px] mx-auto px-6 py-5 space-y-3" aria-label="Videos made here">
            {makes.map((m) => <MakeCard key={m.workId} m={m} project={project} work={work} setProject={setProject} onEdit={onEdit} onOpenWork={onOpenWork} />)}
          </div>
        ) : (
          <div className="h-full flex flex-col items-center justify-center px-6 py-10 text-center">
            <Film className="w-7 h-7 shrink-0 text-[var(--color-text-muted)]" aria-hidden="true" />
            <h2 className="mt-3 text-[17px] font-semibold">Make a video</h2>
            <p className="mt-1 max-w-[520px] text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              Describe it below and press Make. Lotus writes the script, records the voice, films or draws each scene and puts it together on this computer. Then you can trim it, add captions and export it in Edit.
            </p>
            <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2 w-full max-w-[720px]" role="radiogroup" aria-label="How it is made">
              {KINDS.map((k) => (
                <button key={k.id} type="button" role="radio" aria-checked={form.kind === k.id} onClick={() => set({ kind: k.id })}
                  className={cx('p-2.5 rounded-[10px] text-left bg-[var(--color-bg-card)] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)] transition-shadow',
                    form.kind === k.id ? 'shadow-[0_0_0_1.5px_var(--color-accent-fill)]' : 'shadow-[0_0_0_0.5px_var(--sep)] hover:shadow-[0_0_0_1px_var(--sep)]')}>
                  <span className={cx('inline-flex', form.kind === k.id ? 'text-[var(--color-accent-vibrant)]' : 'text-[var(--color-text-muted)]')}>{KIND_ICON[k.id]}</span>
                  <span className="block mt-1.5 text-[12px] font-semibold leading-tight">{k.label}</span>
                  <span className="block mt-0.5 text-[11px] leading-snug text-[var(--color-text-muted)]">{k.id === 'film' && b.machine && !canFilmHere ? 'This computer’s graphics card can’t film AI footage. A picture per scene works instead.' : k.detail}</span>
                </button>
              ))}
            </div>
            {form.kind !== 'animate' && form.kind !== 'narrate' && form.kind !== 'pictures' && (
              <Starters id="video" className="mt-6 max-w-[640px]" groups={VIDEO_STARTERS}
                onPick={(text, g) => { const shape = (g as typeof VIDEO_STARTERS[number]).shape; set({ about: text, ...(shape ? { shape } : {}) }); }} />
            )}
          </div>
        )}
      </div>

      <PromptDock>
        {blockers.map((x) => (
          <div key={x.text} role="status" className="mb-2 px-1 flex items-center gap-2 text-[12px] text-[var(--color-text-muted)]">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[var(--c-orange)]" aria-hidden="true" /><span className="flex-1 leading-snug">{x.text}</span>{x.action}
          </div>
        ))}
        {notice && <PromptNotice>{notice}</PromptNotice>}
        {error && <PromptNotice tone="error">{error}</PromptNotice>}
        <PromptShell
          tray={<TrayRow actions={<>
            {scenesShown && <TrayButton onClick={() => { setScenesOpen((o) => !o); if (!form.scenes.length) set({ scenes: [{ say: '', show: '' }] }); }} icon={<ListOrdered className="w-4 h-4" />}
              label={form.scenes.length ? `Scenes · ${form.scenes.length}` : 'Scenes'} title="Write each scene yourself: what the voice says and what it shows. Leave it empty and Lotus writes them." />}
            {onPlanInChat && <TrayButton onClick={() => onPlanInChat(form.about)} icon={<MessageSquare className="w-4 h-4" />} label="Plan in Chat" title="Plan the video with the assistant first. It asks before it starts anything." />}
            <TrayButton onClick={onOpenModels} icon={<Boxes className="w-4 h-4" />} label="Models" title="Video, image and voice models" />
          </>} status={status ? <TrayNote>{status}</TrayNote> : undefined} />}>
          {(form.kind === 'film' || (form.kind === 'animate' && aiReady)) && <VramMeter />}
          {scenesOpen && scenesShown && (
            <div className="px-3.5 pt-3 space-y-1.5 max-h-[280px] overflow-y-auto" aria-label="Scenes">
              {form.scenes.map((s, i) => (
                <div key={i} className="flex items-start gap-2">
                  <span className="w-5 pt-1.5 text-right text-[12px] tabular-nums text-[var(--color-text-muted)] shrink-0">{i + 1}</span>
                  <div className="flex-1 min-w-0 grid grid-cols-2 gap-1.5">
                    <TextInput value={s.say} onChange={(e) => setScene(i, { say: e.target.value })} placeholder="The voice says…" aria-label={`Scene ${i + 1}: what the voice says`} />
                    <TextInput value={s.show ?? ''} onChange={(e) => setScene(i, { show: e.target.value })} placeholder="It shows… (optional)" aria-label={`Scene ${i + 1}: what it shows`} />
                  </div>
                  <IconBtn label={`Remove scene ${i + 1}`} onClick={() => set({ scenes: form.scenes.filter((_, k) => k !== i) })}><X className="w-3.5 h-3.5" /></IconBtn>
                </div>
              ))}
              <div className="flex items-center gap-2 pl-7">
                <Btn size="sm" variant="ghost" icon={<Plus className="w-3 h-3" />} disabled={form.scenes.length >= 30} onClick={() => set({ scenes: [...form.scenes, { say: '', show: '' }] })}>Add Scene</Btn>
                {form.scenes.length > 0 && <Btn size="sm" variant="ghost" icon={<Trash2 className="w-3 h-3" />} onClick={() => { set({ scenes: [] }); setScenesOpen(false); }}>Let Lotus Write Them</Btn>}
              </div>
            </div>
          )}
          {takesFiles && (form.files.length > 0 || media.some(fits)) && (
            <div className="flex flex-wrap items-center gap-2 px-3.5 pt-3" aria-label="Footage for this video">
              {form.files.map((f) => {
                const m = media.find((x) => x.file === f);
                return (
                  <span key={f} className="inline-flex items-center gap-2 h-10 pl-1 pr-1 rounded-[8px] bg-[var(--hover)] text-[12px]">
                    {m?.thumb ? <img src={m.thumb} alt="" className="w-8 h-8 rounded-[5px] object-cover" /> : <span className="w-8 h-8 rounded-[5px] bg-[var(--pressed)]" />}
                    <span className="max-w-[140px] truncate">{form.kind === 'film' ? 'Same character' : f}</span>
                    <IconBtn label={`Remove ${f}`} className="!w-5 !h-5" onClick={() => pick(f)}><X className="w-3 h-3" /></IconBtn>
                  </span>
                );
              })}
              {form.kind === 'film' && character && (
                <TextInput className="!w-[220px]" value={form.who ?? ''} onChange={(e) => set({ who: e.target.value })} placeholder='Who is it? e.g. "the orange fox mascot"' aria-label="Who the character is" />
              )}
              {!form.files.length && <span className="text-[12px] text-[var(--color-text-muted)]">{form.kind === 'film' ? 'Optional: add a clear picture of a person, pet or mascot to keep them the same in every shot (only people who said yes).' : kind.needs === 'video' ? 'Pick the video to narrate with +.' : kind.needs === 'picture' ? 'Pick the picture with +.' : 'Pick your pictures with +, in order.'}</span>}
            </div>
          )}
          <PromptText value={form.about} onChange={(e) => set({ about: e.target.value })} onKeyDown={onKey} aria-label="What the video is about" placeholder={placeholder} />
          <PromptRow
            attach={takesFiles ? (
              <Popover up trigger={(o, t) => (
                <button type="button" onClick={t} aria-label="Add footage" aria-expanded={o} data-tip={kind.needs === 'video' ? 'Pick the video' : form.kind === 'film' ? 'Keep a character the same (a picture)' : 'Pick pictures'}
                  className="tip w-8 h-8 inline-flex items-center justify-center rounded-full text-[var(--color-text-main)] hover:bg-[var(--hover)] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]"><Plus className="w-[18px] h-[18px]" /></button>
              )} className="w-[280px]">
                {(close) => (<>
                  <MenuItem onClick={() => { close(); fileInput.current?.click(); }}><Plus className="w-3.5 h-3.5" />{kind.needs === 'video' ? 'Choose a video…' : one ? 'Choose a picture…' : 'Choose pictures…'}</MenuItem>
                  {media.some(fits) && <div className="my-1 border-t border-[var(--sep)]" />}
                  {media.filter(fits).map((m) => (
                    <MenuItem key={m.file} onClick={() => { pick(m.file); if (one) close(); }}>
                      {m.thumb ? <img src={m.thumb} alt="" className="w-8 h-5 rounded-[3px] object-cover" /> : <span className="w-8 h-5 rounded-[3px] bg-[var(--hover)]" />}
                      <span className="flex-1 truncate">{m.file}</span>{form.files.includes(m.file) && <Check className="w-3.5 h-3.5 text-[var(--color-accent-vibrant)]" />}
                    </MenuItem>
                  ))}
                </>)}
              </Popover>
            ) : undefined}
            chips={<>
              <input ref={fileInput} type="file" hidden multiple={!one} accept={accept} onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
              <Popover up trigger={(o, t) => <ModeButton on={o} onClick={t} icon={KIND_ICON[form.kind]} label={kind.short} title="How the video is made" />} className="w-[320px]">
                {(close) => KINDS.map((k) => (
                  <MenuItem key={k.id} active={k.id === form.kind} onClick={() => { set({ kind: k.id }); close(); }} className="!items-start">
                    <span className="mt-0.5">{KIND_ICON[k.id]}</span>
                    <span className="min-w-0"><span className="block font-medium">{k.label}{k.id === 'film' && !canFilmHere && b.machine ? ' · not on this card' : ''}</span><span className="block text-[12px] opacity-75 leading-snug whitespace-normal">{k.detail}</span></span>
                  </MenuItem>
                ))}
              </Popover>
              {form.kind !== 'animate' && form.kind !== 'narrate' && (
                <Popover up trigger={(o, t) => <ModeButton on={o} onClick={t} icon={<Timer className="w-4 h-4" />} label={`${form.seconds} s`} title="About how long" />}>
                  {(close) => LENGTHS.map((s) => <MenuItem key={s} active={s === form.seconds} onClick={() => { set({ seconds: s }); close(); }}>About {s} seconds</MenuItem>)}
                </Popover>
              )}
              {form.kind !== 'narrate' && (
                <Popover up trigger={(o, t) => <ModeButton on={o} onClick={t} icon={<span className={cx('inline-block border-[1.5px] border-current rounded-[2px]', form.shape === '9:16' ? 'w-2 h-3.5' : form.shape === '1:1' ? 'w-3 h-3' : 'w-3.5 h-2')} aria-hidden="true" />} label={form.shape} title="Shape" />}>
                  {(close) => SHAPES.map((s) => <MenuItem key={s.id} active={s.id === form.shape} onClick={() => { set({ shape: s.id }); close(); }}><span className="flex-1">{s.label}</span><span className="text-[12px] opacity-70">{s.hint}</span></MenuItem>)}
                </Popover>
              )}
              {(form.kind === 'film' || (form.kind === 'animate' && aiReady && usableCan)) && (
                <ModeButton on={form.quality === 'draft'} onClick={() => set({ quality: form.quality === 'draft' ? 'final' : 'draft' })} icon={<Sparkles className="w-4 h-4" />} label="Draft"
                  title="Quick draft first: about a quarter of the time, lower quality. Turn it off for full quality." />
              )}
              {form.kind === 'animate' && <>
                <ModeButton on={!!form.loop} onClick={() => set({ loop: !form.loop })} icon={<RotateCcw className="w-4 h-4" />} label="Loop" title="Loop smoothly (for a site, a sticker or a background)" />
                <ModeButton on={!!form.gif} onClick={() => set({ gif: !form.gif })} icon={<ImageIcon className="w-4 h-4" />} label="GIF" title="Also save a GIF" />
              </>}
              {form.kind === 'narrate' && (
                <Popover up trigger={(o, t) => <ModeButton on={o} onClick={t} icon={<Film className="w-4 h-4" />} label={{ lower: 'Lower its sound', mute: 'Mute its sound', keep: 'Keep its sound' }[form.original ?? 'lower']} title="The video’s own sound under the voice" />}>
                  {(close) => (['lower', 'mute', 'keep'] as const).map((x) => <MenuItem key={x} active={(form.original ?? 'lower') === x} onClick={() => { set({ original: x }); close(); }}>{{ lower: 'Lower it under the voice', mute: 'Mute it', keep: 'Keep it as it is' }[x]}</MenuItem>)}
                </Popover>
              )}
            </>}
            picker={form.kind !== 'animate' ? (
              <Popover up align="right" className="w-[260px]" trigger={(o, t) => (
                <PickerButton open={o} onClick={t} title="Voice" icon={<Mic className="w-3.5 h-3.5 shrink-0" />} text={form.voice === 'auto' ? 'Best voice' : voices.find((v) => v.id === form.voice)?.name ?? 'Best voice'}
                  chevron={<ChevronDown className={cx('w-3.5 h-3.5 shrink-0 opacity-70 transition-transform', o && 'rotate-180')} />} />
              )}>
                {(close) => (<>
                  <MenuItem active={form.voice === 'auto'} onClick={() => { set({ voice: 'auto' }); close(); }}>Let Lotus choose the best voice</MenuItem>
                  {voices.map((v) => <MenuItem key={v.id} active={v.id === form.voice} onClick={() => { set({ voice: v.id }); close(); }}><span className="truncate">{v.name}{v.mine ? ' (yours)' : ''}</span></MenuItem>)}
                  <div className="my-1 border-t border-[var(--sep)]" />
                  <MenuItem onClick={() => { close(); onOpenModels(); }}><Boxes className="w-3.5 h-3.5" />Get more voices…</MenuItem>
                </>)}
              </Popover>
            ) : undefined}
            send={<SendButton onClick={() => void make()} disabled={starting || blocked || !!filesProblem} label="Make video" tip={blocked ? blockers[0].text : filesProblem ?? 'Make video (Enter)'} icon={starting ? <Loader2 className="w-4 h-4 animate-spin" /> : undefined} />} />
        </PromptShell>
      </PromptDock>
    </div>
  );
};

/** One video made here: how it is going, then the video itself. */
const MakeCard: React.FC<{ m: Make; project: Project; work: Work; setProject: Props['setProject']; onEdit: () => void; onOpenWork: (id: string) => void }> = ({ m, project, work, setProject, onEdit, onOpenWork }) => {
  const item = work.items.find((w) => w.id === m.workId);
  const running = work.runningIds.includes(m.workId);
  const st = makeStatus(m, item, running);
  const [url, setUrl] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => { if (st.state === 'done') return; const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, [st.state]);

  useEffect(() => {
    if (!m.file) return;
    let live = true;
    previewUrl(project.id, m.file).then((u) => { if (live) setUrl(u); }).catch(() => undefined);
    return () => { live = false; };
  }, [m.file, project.id]);

  const done = st.steps.filter((s) => s.status === 'done').length;
  const busy = st.state === 'starting' || st.state === 'running' || st.state === 'waiting' || st.state === 'finishing';
  const remove = () => setProject((q) => ({ ...q, makes: (q.makes ?? []).filter((x) => x.workId !== m.workId) }), 'Removed from this list');
  return (
    <article className="rounded-[12px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)] overflow-hidden" aria-label={m.title}>
      {m.state === 'done' && m.file && (
        <div className={cx('bg-black flex items-center justify-center', m.shape === '9:16' ? 'h-[420px]' : '')}>
          {url ? <video src={url} controls className={cx(m.shape === '9:16' ? 'h-full' : 'w-full', 'max-h-[420px]')} aria-label={`Video: ${m.title}`} /> : <Loader2 className="w-5 h-5 my-16 animate-spin text-white/70" />}
        </div>
      )}
      <div className="px-3.5 py-3 flex items-start gap-3">
        <span className={cx('w-7 h-7 rounded-[8px] shrink-0 inline-flex items-center justify-center', st.state === 'failed' ? 'bg-[var(--hover)] text-[var(--c-red)]' : 'bg-[var(--color-accent-pastel)] text-[var(--color-accent-vibrant)]')} aria-hidden="true">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : st.state === 'done' ? <Check className="w-3.5 h-3.5" /> : st.state === 'failed' ? <AlertTriangle className="w-3.5 h-3.5" /> : <Square className="w-3 h-3" />}
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-[13px] font-semibold truncate">{m.title}</p>
          <p className="text-[12px] text-[var(--color-text-muted)] leading-snug" role={busy ? 'status' : undefined} aria-live={busy ? 'polite' : undefined}>
            {st.state === 'done' ? `${kindById(m.kind).short} · ${m.shape} · in this video’s footage${project.clips.some((c) => c.file === m.file) ? ' and on the timeline' : ''}`
              : st.state === 'failed' ? (st.error ?? m.error ?? 'It stopped with a problem.')
                : st.state === 'stopped' ? 'Stopped before it finished.'
                  : `${st.now ?? 'Working'}${done ? ` · ${done} step${done === 1 ? '' : 's'} done` : ''} · started ${since(Date.now() - m.started)}${since(Date.now() - m.started) === 'just now' ? '' : ' ago'}`}
          </p>
          {st.state === 'waiting' && st.ask && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-[12px]">{st.ask.ask}</span>
              <Btn size="sm" variant="primary" onClick={() => void work.decide(st.ask!, true)}>Allow</Btn>
              <Btn size="sm" onClick={() => void work.decide(st.ask!, false)}>Deny</Btn>
            </div>
          )}
          {busy && st.steps.length > 0 && (
            <ol className="mt-2 space-y-0.5" aria-label="Steps">
              {st.steps.slice(-5).map((s, i) => (
                <li key={i} className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-muted)]">
                  {s.status === 'running' ? <Loader2 className="w-3 h-3 animate-spin text-[var(--color-accent-vibrant)]" /> : s.status === 'done' ? <Check className="w-3 h-3" /> : s.status === 'error' ? <X className="w-3 h-3 text-[var(--c-red)]" /> : <span className="w-3 h-3 rounded-full shadow-[inset_0_0_0_1px_var(--sep)]" />}
                  <span className="truncate">{s.label}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {st.state === 'done' && <Btn size="sm" variant="primary" icon={<Scissors className="w-3 h-3" />} onClick={onEdit}>Edit</Btn>}
          {busy && <Btn size="sm" icon={<Square className="w-3 h-3" />} onClick={() => work.stop(m.workId)}>Stop</Btn>}
          <Btn size="sm" variant="ghost" onClick={() => onOpenWork(m.workId)}>Steps</Btn>
          {!busy && <IconBtn label="Remove from this list" onClick={remove}><X className="w-3.5 h-3.5" /></IconBtn>}
        </div>
      </div>
    </article>
  );
};

