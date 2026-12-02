import { Starters } from '../common/Starters';
import { IMAGE_STARTERS, type StarterGroup } from '../../data/starters';
import { modelForStyle } from '../../models/imageStyle';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { offerUndo, flushUndo } from '../common/Alerts';
import { useCommand } from '../../lib/commands';
import { BuiltinNotice, EngineNotice } from '../common/EngineNotice';
import { SlidersHorizontal, Palette, Boxes, Plus, ArrowUp, Check, ChevronDown, Sparkles, ChevronLeft, ChevronRight, Copy, Download, Dices, ImageIcon, Layers, Paintbrush, Shuffle, Square, Trash2, X, ZoomIn, MoveDiagonal, Maximize2, Star, Scissors, Repeat, LayoutGrid, Images, Expand, Grid2x2, Wand2, PersonStanding, Brush, SquareDashed, Smile, Hand, Spline } from 'lucide-react';
import { ExtendDialog, GridDialog, RemixDialog, RoundsDialog, TilePreview } from '../images/ImageTools';
import { GalleryView } from '../images/GalleryView';
import { AreasDialog, GuideDialog, SketchDialog } from '../images/GuideTools';
import { guideLabel, type GuideKind } from '../../images/guides';
import { CHECKER } from '../../images/canvas';
import { gridLimit, hiresPlan, maxMegapixels, slowNote } from '../../images/edit';
import { useBuiltins } from '../../lib/builtins';
import { GeneratedImage } from '../../types/lotus';
import { ChatFolder } from '../../types/lotus';
import { DEFAULT_PARAMS, Gallery, ImageParams, type ActiveGuide } from '../../hooks/useGallery';
import { comfy, ComfyStats, dimensionsFor } from '../../services/comfyService';
import { engineUrl } from '../../services/engineConfig';
import { usePanels } from '../../lib/panels';
import { DictateButton, callTalk } from '../common/PromptParts';
import { VramMeter, ModeButton, PickerButton, PromptDock, PromptNotice, PromptRow, PromptShell, PromptText, RoundIcon, SendButton, TrayButton, TrayNote, TrayRow } from '../common/PromptBox';
import { prettyModelName } from '../../models/names';
import { usePersisted, uid } from '../../lib/persist';
import { useFileIntake } from '../../lib/fileDrop';
import { Banner, Btn, Empty, Gauge, IconBtn, Progress, Stepper, TextArea, TextInput, cx } from '../common/ui';
import { InspectorPane, KV, MenuItem, Popover, Section, SliderField } from '../common/Pane';
import { ImageSidebar } from '../images/ImageSidebar';
import { MaskEditor } from '../images/MaskEditor';
import { LoraPicker } from '../images/LoraPicker';
import { ImageViewer } from '../images/ImageViewer';
import { recipeFor } from '../../setup/catalog';
import { FAMILIES, RESOLUTIONS, guessFamily, imageStage, resolutionFit, sizeFor, type ImageProfile } from '../../models/imageProfiles';
import { putBack, takeOut } from '../../lib/undoList';
import { copyText } from '../../lib/copyText';

const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '21:9'];
interface Style { id: string; name: string; prompt: string; negative?: string }
interface Props { g: Gallery; comfyUp: boolean | null; checkpoints: string[]; onOpenEngines: () => void; onOpenModels: () => void;
  /** Session 17: Lotus's own engine makes the images; `profiles` are the complete image setups, `builtinLoras` the LoRA files. */
  builtin?: boolean; profiles?: ImageProfile[]; builtinLoras?: string[] }

const SLASH = [
  { name: 'ar', args: '<16:9 | 1024x768>', help: 'Aspect ratio or size' },
  { name: 'seed', args: '<number|random>', help: 'Lock or unlock the seed' },
  { name: 'steps', args: '<n>', help: 'Sampling steps' },
  { name: 'cfg', args: '<n>', help: 'Guidance scale' },
  { name: 'count', args: '<1|2|4|8>', help: 'Images per run' },
  { name: 'neg', args: '<text>', help: 'Negative prompt' },
];

export const ImageWorkspace: React.FC<Props> = ({ g, comfyUp, checkpoints, onOpenEngines, onOpenModels, builtin = false, profiles = [], builtinLoras = [] }) => {
  // The gallery lives in App, so a run keeps going (and lands in its row) when you open another page.
  // Its progress shows only on the generation it belongs to; other rows look normal meanwhile.
  const busyHere = g.busy && g.busyId === g.activeId;
  const [stored, setParams] = usePersisted<ImageParams>('lotus.image.params.v1', DEFAULT_PARAMS);
  const params: ImageParams = { ...DEFAULT_PARAMS, ...stored };
  const [loraList, setLoraList] = useState<string[]>([]);
  const loras = params.loras ?? [];
  const [folders, setFolders] = usePersisted<ChatFolder[]>('lotus.imgfolders.v1', []);
  const [styles, setStyles] = usePersisted<Style[]>('lotus.styles.v1', []);
  const { right: showInspector, setRight: setShowInspector } = usePanels();
  const [tab, setTab] = usePersisted<'params' | 'styles' | 'details'>('lotus.image.tab.v1', 'params');
  const [prompt, setPrompt] = useState('');
  // Reference images (0.9.5: several). FLUX.2 uses them all; other models start from the first.
  const [refs, setRefs] = useState<{ id: string; blob: Blob; url: string; name: string }[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [maskOpen, setMaskOpen] = useState(false);
  // 0.30 tools.
  const [tool, setTool] = useState<null | 'extend' | 'remix' | 'rounds' | 'grid' | 'tile' | 'guide' | 'sketch' | 'areas'>(null);
  // 0.31: the guide in the prompt box (used by Generate until it is removed), and the kind the window opens on.
  const [guide, setGuide] = useState<ActiveGuide | null>(null);
  const [guideKind, setGuideKind] = useState<GuideKind>('pose');
  const openGuide = (k: GuideKind) => { setGuideKind(k); setTool('guide'); };
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [seedCopied, setSeedCopied] = useState(false);
  const bs = useBuiltins();
  const machine = bs.machine;
  const guideFiles = (bs.imageFiles.controlnet ?? []).map((f) => f.file);
  const [viewing, setViewing] = useState(false);
  const [sel, setSel] = useState(0);
  const [styleName, setStyleName] = useState('');
  const [stats, setStats] = useState<ComfyStats | null>(null);
  const [lists, setLists] = useState<{ samplers: string[]; schedulers: string[] }>({ samplers: [], schedulers: [] });
  const set = (p: Partial<ImageParams>) => setParams((x) => ({ ...x, ...p }));

  useEffect(() => { if (!builtin && checkpoints.length && !checkpoints.includes(params.checkpoint)) set({ checkpoint: checkpoints[0] }); }, [checkpoints, builtin]); // eslint-disable-line react-hooks/exhaustive-deps
  const profile = builtin ? (profiles.find((p) => p.id === params.profile) ?? profiles[0]) : undefined;
  useEffect(() => { if (builtin && profiles.length && !profiles.some((p) => p.id === params.profile)) set({ profile: profiles[0].id }); }, [builtin, profiles.map((p) => p.id).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (builtin) setLoraList(builtinLoras); }, [builtin, builtinLoras.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!comfyUp || builtin) { setStats(null); return; } void comfy.samplers().then(setLists); }, [comfyUp, builtin]);
  // LoRAs: read when ComfyUI is up and again whenever the window regains focus (after a download in Models).
  useEffect(() => {
    if (builtin) return;
    if (!comfyUp) { setLoraList([]); return; }
    const load = () => { void comfy.loras().then(setLoraList); };
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [comfyUp, builtin]);
  // A LoRA that was deleted from disk is dropped from the selection once the list has loaded.
  useEffect(() => {
    if (loraList.length && loras.some((l) => !loraList.includes(l.name))) setParams((x) => ({ ...x, loras: (x.loras ?? []).filter((l) => loraList.includes(l.name)) }));
  }, [loraList]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!comfyUp || builtin) return;
    let off = false;
    const tick = () => comfy.stats().then((s) => { if (!off) setStats(s); }).catch(() => undefined);
    void tick(); const t = setInterval(tick, 4000);
    return () => { off = true; clearInterval(t); };
  }, [comfyUp]);

  const cur = g.current;
  const dims = useMemo(() => (profile ? sizeFor(params.aspect, profile, params.resolution) : dimensionsFor(params.aspect, params.checkpoint, params.resolution)), [params.aspect, params.checkpoint, profile, params.resolution]);
  /** What the model was trained at (side of a square), for the Resolution hint. */
  // The model's own sampling defaults (its family's), for the Steps hint and the reset button.
  const sampleDefaults = profile ? { steps: FAMILIES[profile.family].steps, cfg: FAMILIES[profile.family].cfg } : { steps: DEFAULT_PARAMS.steps, cfg: DEFAULT_PARAMS.cfg };
  const nativeRes = useMemo(() => (profile ? sizeFor('1:1', profile) : dimensionsFor('1:1', params.checkpoint)).width, [params.checkpoint, profile]);
  const customSize = !ASPECTS.includes(params.aspect);
  const resFit = resolutionFit(params.resolution ?? 0, nativeRes);
  // 0.30 Hires fix: the size it ends at, lowered when this computer hasn't the memory for more.
  const hires = hiresPlan(dims.width, dims.height, params.hiresScale ?? 2, machine);

  // ── Prompt deck: / commands and @Style ────────────────────────────────────
  const slashQ = /^\/(\w*)$/.exec(prompt)?.[1];
  const atQ = /(?:^|\s)@([\w-]*)$/.exec(prompt)?.[1];
  const slashItems = slashQ === undefined ? [] : SLASH.filter((c) => c.name.startsWith(slashQ.toLowerCase()));
  const atItems = atQ === undefined ? [] : styles.filter((s) => s.name.toLowerCase().replace(/\s+/g, '-').includes(atQ.toLowerCase()));
  const menu = slashItems.length ? 'slash' : atItems.length ? 'at' : null;
  useEffect(() => setSel(0), [menu, slashQ, atQ]);
  const handle = (s: Style) => s.name.toLowerCase().replace(/\s+/g, '-');

  const runCommand = (name: string, arg: string): string => {
    switch (name) {
      case 'ar': { const ok = /^\d+:\d+$/.test(arg) || /^\d{2,5}\s*[x×]\s*\d{2,5}$/.test(arg); if (!ok) return 'Use a ratio like 16:9 or a size like 1024x768.'; set({ aspect: arg.replace(/\s+/g, '') }); return `Canvas ${arg}`; }
      case 'seed': if (arg === 'random' || arg === 'off') { set({ seed: null }); return 'Seed unlocked.'; } else { const v = parseInt(arg, 10); if (!(v >= 0)) return 'Use a whole number, or “random”.'; set({ seed: v }); return `Seed ${v}`; }
      case 'steps': { const v = parseInt(arg, 10); if (!(v >= 1 && v <= 150)) return 'Steps: 1–150.'; set({ steps: v }); return `Steps ${v}`; }
      case 'cfg': { const v = parseFloat(arg); if (!(v >= 0 && v <= 30)) return 'CFG: 0–30.'; set({ cfg: v }); return `CFG ${v}`; }
      case 'count': { const v = parseInt(arg, 10); if (![1, 2, 4, 8].includes(v)) return 'Count: 1, 2, 4 or 8.'; set({ count: v }); return `${v} per run`; }
      case 'neg': set({ negative: arg }); return 'Negative prompt updated.';
    }
    return '';
  };

  const expand = (text: string) => {
    let p = text, neg = params.negative;
    for (const s of styles) { const tag = `@${handle(s)}`; if (p.includes(tag)) { p = p.replace(tag, s.prompt); if (s.negative) neg = `${neg}, ${s.negative}`; } }
    return { p: p.replace(/\s{2,}/g, ' ').trim(), neg };
  };

  const go = () => {
    const t = prompt.trim();
    const cmd = /^\/(\w+)\s*(.*)$/s.exec(t);
    if (cmd && SLASH.some((c) => c.name === cmd[1])) { setNotice(runCommand(cmd[1], cmd[2].trim())); setPrompt(''); return; }
    if (!t || g.busy || (builtin ? !profile : !params.checkpoint)) return;
    setNotice(null);
    const { p, neg } = expand(t);
    const q = { ...params, negative: neg, profile: profile?.id ?? params.profile };
    if (guide) { void g.guided(p, q, guide, refs.map((r) => r.blob)); return; }
    void g.generate(p, q, refs.map((r) => r.blob));
  };

  const pick = (i: number) => {
    if (menu === 'slash') setPrompt(`/${slashItems[i].name} `);
    else if (menu === 'at') setPrompt((t) => t.replace(/@[\w-]*$/, `@${handle(atItems[i])} `));
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (menu) {
      const n = menu === 'slash' ? slashItems.length : atItems.length;
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => (s + 1) % n); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => (s - 1 + n) % n); return; }
      if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); pick(sel); return; }
      if (e.key === 'Escape') { setPrompt((t) => t.replace(/[/@][\w-]*$/, '')); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); }
  };

  const MAX_REFS = 8;
  /** Adds reference images (dropped, pasted or chosen); anything that isn't an image is skipped with a note. */
  const takeRefs = (list: File[] | FileList | null | undefined) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    const images = files.filter((f) => f.type.startsWith('image/'));
    const skipped = files.length - images.length;
    const room = Math.max(0, MAX_REFS - refs.length);
    const add = images.slice(0, room).map((f) => ({ id: uid('ref'), blob: f as Blob, url: URL.createObjectURL(f), name: f.name }));
    const over = images.length - add.length;
    setNotice(skipped || over ? [skipped ? `${skipped} file${skipped > 1 ? 's' : ''} skipped: references have to be images.` : '', over ? `Up to ${MAX_REFS} reference images; ${over} not added.` : ''].filter(Boolean).join(' ') : null);
    if (add.length) setRefs((cur) => [...cur, ...add]);
  };
  const removeRef = (id: string) => setRefs((l) => l.filter((r) => r.id !== id));
  const firstRef = (id: string) => setRefs((l) => { const r = l.find((x) => x.id === id); return r ? [r, ...l.filter((x) => x.id !== id)] : l; });
  // Drop images anywhere on the Images page, or paste them.
  const drag = useFileIntake(takeRefs, { enabled: !viewing && !maskOpen });
  const multiRef = builtin && !!profile && !!FAMILIES[profile.family]?.refImages;

  const copyPrompt = () => { if (!cur) return; void copyText(cur.prompt); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  const download = () => { if (!cur) return; const a = document.createElement('a'); a.href = cur.url; a.download = `lotus-${cur.seed}-${cur.id}.png`; a.click(); };
  const useAsReference = () => { if (cur?.blob && refs.length < MAX_REFS) setRefs((l) => [...l, { id: uid('ref'), blob: cur.blob!, url: cur.url, name: 'Current image' }]); };
  const reuse = (im: GeneratedImage) => { setPrompt(im.prompt); set({ negative: im.negativePrompt ?? params.negative, steps: im.steps, cfg: im.cfg, seed: im.seed, checkpoint: im.checkpoint, loras: im.loras ?? [], ...(im.sampler ? { sampler: im.sampler } : {}) }); };

  const actionBtn = 'h-8 px-2.5 inline-flex items-center gap-1.5 rounded-[7px] text-[12px] font-medium text-white hover:bg-white/20 disabled:opacity-40';

  /** An example prompt: also make sure the selected model can draw that kind of picture (Photo on an anime model, 0.15.0). */
  const pickStarter = (text: string, group: StarterGroup) => {
    setPrompt(text);
    const models = builtin ? profiles.map((p) => ({ id: p.id, name: `${p.name} ${p.files.model ?? ''}`, label: p.name })) : checkpoints.map((c) => ({ id: c, name: c }));
    const current = models.find((m) => m.id === (builtin ? profile?.id : params.checkpoint));
    const { switchTo, note } = modelForStyle(group.style, current, models);
    if (switchTo) set(builtin ? { profile: switchTo.id } : { checkpoint: switchTo.id });
    setNotice(note ?? null);
  };
  const newImage = () => { g.newSession(); setPrompt(''); set({ seed: null }); setRefs([]); };
  useCommand('new-image', newImage);

  // Deleting a generation hides it at once and offers Undo; it is removed when the Undo note closes.
  const gRef = useRef(g);
  gRef.current = g;
  const [hiddenGen, setHiddenGen] = useState<Set<string>>(() => new Set());
  const unhideGen = (id: string) => setHiddenGen((h) => { const n = new Set(h); n.delete(id); return n; });
  /** Deletes one image of a generation, with Undo (it comes back in the same place). */
  const deleteImage = (v: { id: string }) => {
    const sid = g.active.id;
    const s0 = g.active;
    const { item, index } = takeOut(s0.versions, v.id);
    if (!item) return;
    g.removeVersion(sid, v.id);
    offerUndo('Image deleted', () => gRef.current.patch(sid, (x) => ({ ...x, versions: putBack(x.versions, item, index), index })), () => undefined);
  };
  const deleteGen = (id: string) => {
    const s = g.sessions.find((x) => x.id === id);
    if (!s?.versions.length) { g.remove(id); return; }
    setHiddenGen((h) => new Set(h).add(id));
    if (g.activeId === id) { const next = g.sessions.find((x) => x.id !== id && !hiddenGen.has(x.id)); if (next) g.setActiveId(next.id); else g.newSession(); }
    offerUndo('Generation deleted', () => { unhideGen(id); gRef.current.setActiveId(id); }, () => { gRef.current.remove(id); unhideGen(id); });
  };
  useEffect(() => () => flushUndo(), []);

  return (
    <div className="flex-1 min-h-0 flex bg-[var(--color-bg-panel)] overflow-hidden">

      <ImageSidebar busyId={g.busy ? g.busyId : null} sessions={g.sessions.filter((s) => !hiddenGen.has(s.id))} activeId={g.activeId} folders={folders} onFolders={setFolders} onSelect={g.setActiveId} onNew={newImage} onDelete={deleteGen} onPatch={g.patch} />

      <div className="relative flex-1 min-w-0 flex flex-col min-h-0">
        {galleryOpen && <GalleryView sessions={g.sessions.filter((x) => !hiddenGen.has(x.id))} onClose={() => setGalleryOpen(false)}
          onFavourite={g.toggleFavourite} onOpen={(sid, i) => { g.setActiveId(sid); g.patch(sid, (x) => ({ ...x, index: i })); setGalleryOpen(false); }} />}
        {g.error && <div className="px-6 pt-3"><Banner tone="error" action={<IconBtn label="Dismiss" onClick={() => g.setError(null)}><X className="w-3.5 h-3.5" /></IconBtn>}>{g.error}</Banner></div>}

        {/* Canvas */}
        <div className="flex-1 min-h-0 p-5 flex flex-col items-center justify-center">
          {!cur && !busyHere && <Empty icon={<ImageIcon className="w-5 h-5" />} title="Nothing generated yet" body={`Describe an image below and press Generate, or start from an example. ${builtin ? 'Lotus' : 'ComfyUI'} makes it on this computer.`} className="flex-1"
            action={<Starters id="images" groups={IMAGE_STARTERS} className="max-w-[640px]" onPick={pickStarter} />} />}
          {(cur || busyHere) && (
            <div className="relative group flex-1 min-h-0 w-full flex items-center justify-center">
              {cur && <img src={cur.url} alt={cur.prompt} draggable={false} onClick={() => { if (!busyHere) setViewing(true); }} style={cur.kind === 'nobg' ? CHECKER : undefined}
                className={cx('max-w-full max-h-full object-contain rounded-[12px] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)]', busyHere ? 'opacity-40 blur-[1px]' : 'cursor-zoom-in')} />}
              {!cur && !(busyHere && g.step?.preview) && <div className="rounded-[12px] bg-[var(--hover)] shadow-[inset_0_0_0_0.5px_var(--sep)]" style={{ aspectRatio: `${dims.width}/${dims.height}`, height: '60%', maxWidth: '100%' }} />}
              {/* 0.38: the picture as it forms, like ComfyUI and Forge (Lotus's engine sends a rough preview every few steps). */}
              {busyHere && g.step?.preview && <img src={g.step.preview} alt="Preview of the picture being made" draggable={false}
                className="absolute inset-0 m-auto max-w-full max-h-full object-contain rounded-[12px] shadow-[0_0_0_0.5px_var(--sep),var(--shadow-1)]" style={{ aspectRatio: `${dims.width}/${dims.height}`, height: '100%' }} />}

              {busyHere && (
                <div role="status" className="absolute inset-x-6 bottom-6 mx-auto max-w-[420px] p-3.5 rounded-[12px] material-overlay">
                  <div className="flex items-center justify-between text-[13px] mb-2">
                    <span className="font-medium">{g.label}…</span>
                    <span className="tabular-nums text-[var(--color-text-muted)]">{imageStage(g.step, builtin)}{Math.floor(g.elapsed)}s</span>
                  </div>
                  <Progress label="Generating" value={g.step && g.step.total ? g.step.step / g.step.total : null} />
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 text-[12px] text-[var(--color-text-muted)]">
                    <div className="flex justify-between"><dt>Size</dt><dd className="tabular-nums">{g.info ? `${g.info.width}×${g.info.height}` : '—'}</dd></div>
                    <div className="flex justify-between"><dt>Steps</dt><dd className="tabular-nums">{g.info?.steps ?? '—'}</dd></div>
                    <div className="flex justify-between col-span-2"><dt>{builtin ? 'Model' : 'Checkpoint'}</dt><dd className="truncate ml-3">{g.info?.checkpoint ?? '—'}</dd></div>
                  </dl>
                  <Btn size="sm" className="mt-2.5 w-full" icon={<Square className="w-3 h-3" fill="currentColor" />} onClick={g.cancel}>Cancel</Btn>
                  {!builtin && !g.step && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">ComfyUI doesn't report step progress over the connection Lotus uses, so this shows elapsed time.</p>}
                  {builtin && !g.step && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">Loading the model…</p>}
                </div>
              )}

              {cur && !busyHere && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-0.5 p-1 rounded-[10px] bg-black/65 backdrop-blur-md opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity" role="toolbar" aria-label="Image actions">
                  <button type="button" className={actionBtn} onClick={() => setViewing(true)}><Maximize2 className="w-3.5 h-3.5" />Full screen</button>
                  <button type="button" className={actionBtn} onClick={download}><Download className="w-3.5 h-3.5" />Download</button>
                  <Popover up={false} trigger={(_o, t) => <button type="button" className={actionBtn} onClick={t} disabled={!cur.blob}><ZoomIn className="w-3.5 h-3.5" />Upscale</button>}>
                    {(close) => (<>
                      <p className="px-2.5 pt-1.5 text-[12px] text-[var(--color-text-muted)]">AI upscaler (sharp new detail)</p>
                      <MenuItem onClick={() => { close(); void g.upscale(cur, 2, 'photo'); }}>×2 for photos</MenuItem>
                      <MenuItem onClick={() => { close(); void g.upscale(cur, 4, 'photo'); }}>×4 for photos</MenuItem>
                      <MenuItem onClick={() => { close(); void g.upscale(cur, 2, 'drawing'); }}>×2 for drawings and anime</MenuItem>
                      <MenuItem onClick={() => { close(); void g.upscale(cur, 4, 'drawing'); }}>×4 for drawings and anime</MenuItem>
                      <p className="px-2.5 pt-1.5 text-[12px] text-[var(--color-text-muted)]">Plain resize (instant, softer)</p>
                      <MenuItem onClick={() => { close(); void g.upscale(cur, 2, 'plain'); }}>×2 plain</MenuItem>
                      <MenuItem onClick={() => { close(); void g.upscale(cur, 4, 'plain'); }}>×4 plain</MenuItem>
                      {slowNote(machine, 'the AI upscaler') && <p className="px-2.5 py-1.5 max-w-[240px] text-[12px] leading-snug text-[var(--color-text-muted)]">{slowNote(machine, 'the AI upscaler')}</p>}
                    </>)}
                  </Popover>
                  <button type="button" className={actionBtn} onClick={() => void g.variation(cur, params)} disabled={!comfyUp || !cur.blob}><Shuffle className="w-3.5 h-3.5" />Variations</button>
                  <Popover trigger={(_o, t) => <button type="button" className={actionBtn} onClick={t} disabled={!comfyUp || !cur.blob}><Paintbrush className="w-3.5 h-3.5" />Edit</button>}>
                    {(close) => (<>
                      <MenuItem onClick={() => { close(); setMaskOpen(true); }}><Paintbrush className="w-3.5 h-3.5" />Paint Over an Area…</MenuItem>
                      <MenuItem onClick={() => { close(); setTool('extend'); }}><Expand className="w-3.5 h-3.5" />Extend the Canvas…</MenuItem>
                      <MenuItem onClick={() => { close(); setTool('remix'); }}><Wand2 className="w-3.5 h-3.5" />Remix From This Picture…</MenuItem>
                      <MenuItem onClick={() => { close(); setTool('rounds'); }}><Repeat className="w-3.5 h-3.5" />Refine in Rounds…</MenuItem>
                      <div className="my-1 border-t border-[var(--sep)]" />
                      <MenuItem onClick={() => { close(); void g.removeBg(cur); }}><Scissors className="w-3.5 h-3.5" />Remove Background</MenuItem>
                      <MenuItem onClick={() => { close(); void g.fixParts(cur, 'face', params); }}><Smile className="w-3.5 h-3.5" />Fix Faces</MenuItem>
                      <MenuItem onClick={() => { close(); void g.fixParts(cur, 'hand', params); }}><Hand className="w-3.5 h-3.5" />Fix Hands</MenuItem>
                      <MenuItem onClick={() => { close(); setTool('areas'); }}><SquareDashed className="w-3.5 h-3.5" />Redraw Areas…</MenuItem>
                      <MenuItem onClick={() => { close(); openGuide('pose'); }}><PersonStanding className="w-3.5 h-3.5" />Copy Its Pose…</MenuItem>
                      <MenuItem onClick={() => { close(); openGuide('edges'); }}><Spline className="w-3.5 h-3.5" />Keep Its Outlines…</MenuItem>
                      {cur.seamless && <MenuItem onClick={() => { close(); setTool('tile'); }}><Grid2x2 className="w-3.5 h-3.5" />Tiled Preview</MenuItem>}
                    </>)}
                  </Popover>
                  <button type="button" className={actionBtn} aria-pressed={!!cur.favourite} onClick={() => g.toggleFavourite(g.active.id, cur.id)}><Star className="w-3.5 h-3.5" fill={cur.favourite ? 'currentColor' : 'none'} />{cur.favourite ? 'Favourite' : 'Star'}</button>
                  <button type="button" className={actionBtn} onClick={copyPrompt}>{copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}Copy prompt</button>
                </div>
              )}

              {g.active.versions.length > 1 && !busyHere && (
                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 px-1 h-8 rounded-[10px] bg-black/65 text-white text-[12px] tabular-nums backdrop-blur-md">
                  <button type="button" aria-label="Previous version" disabled={g.active.index === 0} onClick={() => g.stepVersion(-1)} className="w-6 h-6 inline-flex items-center justify-center rounded-[6px] hover:bg-white/20 disabled:opacity-40"><ChevronLeft className="w-4 h-4" /></button>
                  {g.active.index + 1} / {g.active.versions.length}
                  <button type="button" aria-label="Next version" disabled={g.active.index === g.active.versions.length - 1} onClick={() => g.stepVersion(1)} className="w-6 h-6 inline-flex items-center justify-center rounded-[6px] hover:bg-white/20 disabled:opacity-40"><ChevronRight className="w-4 h-4" /></button>
                </div>
              )}
            </div>
          )}
          {g.active.versions.length > 1 && (
            <div className="mt-3 flex gap-2 overflow-x-auto max-w-full py-1" role="list" aria-label="Versions">
              {g.active.versions.map((v, i) => (
                <button key={v.id} type="button" role="listitem" aria-label={`Version ${i + 1}`} aria-current={i === g.active.index} onClick={() => g.selectVersion(i)}
                  className={cx('w-12 h-12 rounded-[8px] overflow-hidden shrink-0', i === g.active.index ? 'shadow-[0_0_0_2px_var(--color-accent-fill)]' : 'shadow-[0_0_0_0.5px_var(--sep)] opacity-80 hover:opacity-100')}>
                  <img src={v.url} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Prompt deck */}
        <PromptDock>
            {menu && (
              <div role="listbox" className="absolute bottom-full mb-2 left-0 w-[340px] max-h-56 overflow-y-auto p-1 rounded-[10px] material-overlay z-20">
                {menu === 'slash' ? slashItems.map((c, i) => (
                  <button key={c.name} type="button" role="option" aria-selected={i === sel} onMouseDown={(e) => { e.preventDefault(); pick(i); }} className={cx('w-full flex items-baseline gap-2 px-2.5 py-1.5 rounded-[6px] text-left text-[13px]', i === sel && 'bg-[var(--color-accent-fill)] text-white')}>
                    <span className="font-medium">/{c.name}</span><span className="opacity-70 text-[12px]">{c.args}</span><span className="ml-auto text-[12px] opacity-70">{c.help}</span>
                  </button>
                )) : atItems.map((s, i) => (
                  <button key={s.id} type="button" role="option" aria-selected={i === sel} onMouseDown={(e) => { e.preventDefault(); pick(i); }} className={cx('w-full flex items-baseline gap-2 px-2.5 py-1.5 rounded-[6px] text-left text-[13px]', i === sel && 'bg-[var(--color-accent-fill)] text-white')}>
                    <span className="font-medium">@{handle(s)}</span><span className="ml-auto text-[12px] opacity-70 truncate">{s.prompt}</span>
                  </button>
                ))}
              </div>
            )}
            {comfyUp === false && (builtin ? <BuiltinNotice kind="image" purpose="to generate images" className="mb-2 px-1" /> : <EngineNotice id="comfyui" purpose="to generate images" className="mb-2 px-1" />)}
            {notice && <PromptNotice>{notice}</PromptNotice>}
            <PromptShell drag={drag}
              tray={<TrayRow actions={<>
                <TrayButton onClick={() => { setTab('params'); setShowInspector(true); }} icon={<SlidersHorizontal className="w-4 h-4" />} label="Parameters" title="Canvas, images per run, negative prompt, sampling" />
                <TrayButton onClick={() => { setTab('styles'); setShowInspector(true); }} icon={<Palette className="w-4 h-4" />} label="Styles" title="Saved styles you can call with @ in the prompt" />
                <TrayButton onClick={() => openGuide(guide?.kind ?? 'pose')} icon={<PersonStanding className="w-4 h-4" />} label="Guide" title="Steer the picture with a pose, a depth map, a sketch or outlines" />
                <TrayButton onClick={() => setTool('sketch')} icon={<Brush className="w-4 h-4" />} label="Sketch" title="Paint rough colours where they should go" />
                <TrayButton onClick={() => setTool('areas')} icon={<SquareDashed className="w-4 h-4" />} label="Areas" title="Draw boxes and give each its own prompt" />
                <TrayButton onClick={() => setTool('grid')} icon={<LayoutGrid className="w-4 h-4" />} label="Grid" title="Compare two settings in a labelled grid" />
                <TrayButton onClick={() => setGalleryOpen(true)} icon={<Images className="w-4 h-4" />} label="Gallery" title="Every picture you made: search, filter by model, favourites" />
                <TrayButton onClick={onOpenModels} icon={<Boxes className="w-4 h-4" />} label="Models" title="Get checkpoints and LoRAs" />
                </>} status={<TrayNote>{dims.width}×{dims.height}{params.hires && !refs.length ? ` → ${hires.width}×${hires.height}` : ''} · {params.count} image{params.count > 1 ? 's' : ''}{params.seed !== null ? ` · seed ${params.seed}` : ''}{params.seamless ? ' · seamless' : ''}{guide ? ` · ${guideLabel(guide.kind).toLowerCase()} guide` : ''}{params.fixFaces ? ' · fix faces' : ''}</TrayNote>} />}>
              {/* Video memory in use, as a thin bar along the top edge (numbers in the tip). */}
              <VramMeter fallback={stats && stats.vramTotalGb ? { device: stats.device ?? undefined, totalGb: stats.vramTotalGb, freeGb: stats.vramFreeGb } : null} />
              {guide && (
                <div className="flex flex-wrap items-center gap-2 px-3.5 pt-3" aria-label="Guide">
                  <span className="inline-flex items-center gap-2 h-10 pl-1 pr-1 rounded-[8px] bg-[var(--hover)] text-[12px]">
                    <img src={guide.url} alt="" className="w-8 h-8 rounded-[5px] object-cover bg-black" />
                    <button type="button" className="max-w-[160px] truncate hover:underline" onClick={() => openGuide(guide.kind)} title="Change the guide">{guideLabel(guide.kind)} guide · {Math.round(guide.strength * 100)}%</button>
                    <IconBtn label="Remove the guide" className="!w-5 !h-5" onClick={() => setGuide(null)}><X className="w-3 h-3" /></IconBtn>
                  </span>
                  <span className="text-[12px] text-[var(--color-text-muted)]">Generate follows it until you remove it.</span>
                </div>
              )}
              {(refs.length > 0 || drag) && (
                <div className="flex flex-wrap items-center gap-2 px-3.5 pt-3" aria-label="Reference images">
                  {refs.map((r, i) => {
                    const used = multiRef || i === 0;
                    const label = multiRef ? `Reference ${i + 1}` : i === 0 ? 'Start image' : `Reference ${i + 1}`;
                    return (
                      <span key={r.id} className="inline-flex items-center gap-2 h-10 pl-1 pr-1 rounded-[8px] bg-[var(--hover)] text-[12px]"
                        title={used ? undefined : 'This model starts from one image. Choose Use First to start from this one instead.'}>
                        <img src={r.url} alt="" className={cx('w-8 h-8 rounded-[5px] object-cover', !used && 'opacity-50')} />
                        <span className={cx('max-w-[120px] truncate', !used && 'text-[var(--color-text-muted)]')}>{label}</span>
                        {!used && <button type="button" onClick={() => firstRef(r.id)} className="h-6 px-1.5 rounded-[6px] text-[12px] font-medium text-[var(--color-accent-vibrant)] hover:bg-[var(--hover)]">Use First</button>}
                        <IconBtn label={`Remove ${label}`} className="!w-5 !h-5" onClick={() => removeRef(r.id)}><X className="w-3 h-3" /></IconBtn>
                      </span>
                    );
                  })}
                  {refs.length > 0 && <span className="text-[12px] text-[var(--color-text-muted)]">{multiRef ? `${profile!.name} uses all of them` : `strength ${Math.round(params.denoise * 100)}%`}</span>}
                  {drag && !refs.length && <p className="text-[12px] text-[var(--color-text-muted)] py-2">Drop images to use them as references. You can also paste them.</p>}
                </div>
              )}
              <PromptText value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={onKey} aria-label="Prompt"
                placeholder="Describe the image… (/ for settings, @ for saved styles)" />
              <PromptRow
                attach={<>
                <label className="tip w-8 h-8 inline-flex items-center justify-center rounded-full text-[var(--color-text-main)] hover:bg-[var(--hover)] cursor-default" data-tip="Add reference images (or paste or drop them)">
                  <input type="file" accept="image/*" multiple className="sr-only" aria-label="Add reference images" onChange={(e) => { takeRefs(e.target.files); e.target.value = ''; }} /><Plus className="w-[18px] h-[18px]" />
                </label>
                {cur?.blob && <RoundIcon label="Use the current image as the reference" onClick={useAsReference}><MoveDiagonal className="w-4 h-4" /></RoundIcon>}
                </>}
                chips={<Popover up trigger={(o, t) => (
                  <ModeButton on={loras.length > 0 || o} onClick={t} icon={<Sparkles className="w-4 h-4" />} label={loras.length ? `LoRA · ${loras.length}` : 'LoRA'} title="LoRAs (optional): small add-on models that steer style or subject" />
                )} className="w-[300px] !p-3">
                  {() => <LoraPicker available={loraList} value={loras} comfyUp={comfyUp} onChange={(next) => set({ loras: next })} onGetMore={onOpenModels} />}
                </Popover>}
                mic={<DictateButton talk={callTalk} onText={(said) => setPrompt((p) => (p ? `${p} ${said}` : said))} onNotice={setNotice} />}
                picker={builtin ? (
                  <Popover up align="right" className="w-[300px]" trigger={(o, t) => (
                    <PickerButton open={o} onClick={t} title="Image model" text={profile?.name || 'No image model'}
                      chevron={<ChevronDown className={cx('w-3.5 h-3.5 shrink-0 opacity-70 transition-transform', o && 'rotate-180')} />} />
                  )}>
                    {(close) => (<>
                      {!profiles.length && <p className="p-2.5 text-[12px] text-[var(--color-text-muted)]">No image model is ready yet.</p>}
                      {profiles.map((p) => <MenuItem key={p.id} active={p.id === profile?.id} onClick={() => { set({ profile: p.id }); close(); }}><span className="truncate">{p.name}</span><span className="ml-auto pl-2 text-[12px] opacity-70 shrink-0">{FAMILIES[p.family].label}</span></MenuItem>)}
                      <div className="my-1 border-t border-[var(--sep)]" />
                      <MenuItem onClick={() => { close(); onOpenModels(); }}><Boxes className="w-3.5 h-3.5" />Get or Set Up Models…</MenuItem>
                    </>)}
                  </Popover>
                ) : (
                <Popover up align="right" className="w-[300px]" trigger={(o, t) => (
                  <PickerButton open={o} onClick={t} title={params.checkpoint ? `Checkpoint (image model): ${params.checkpoint}` : 'Checkpoint (image model)'} text={params.checkpoint ? prettyModelName(params.checkpoint) : (comfyUp ? 'No checkpoints' : 'ComfyUI stopped')}
                    chevron={<ChevronDown className={cx('w-3.5 h-3.5 shrink-0 opacity-70 transition-transform', o && 'rotate-180')} />} />
                )}>
                  {(close) => (<>
                    {!checkpoints.length && <p className="p-2.5 text-[12px] text-[var(--color-text-muted)]">{comfyUp ? 'No checkpoints found in ComfyUI’s models folder.' : 'Start ComfyUI to list checkpoints.'}</p>}
                    {checkpoints.map((c) => <MenuItem key={c} active={c === params.checkpoint} onClick={() => { set({ checkpoint: c }); close(); }}><span className="truncate" title={c}>{prettyModelName(c)}</span></MenuItem>)}
                    <div className="my-1 border-t border-[var(--sep)]" />
                    <MenuItem onClick={() => { close(); onOpenModels(); }}><Boxes className="w-3.5 h-3.5" />Get more models…</MenuItem>
                  </>)}
                </Popover>
                )}
                send={g.busy
                  ? <SendButton stop onClick={g.cancel} label="Stop generating" />
                  : <SendButton disabled={!prompt.trim() || (builtin ? !profile : !params.checkpoint) || !comfyUp} onClick={go} label="Generate" tip="Generate (Enter)" />} />
            </PromptShell>
        </PromptDock>
      </div>

      {showInspector && (
        <InspectorPane label="Generation inspector">
          <div className="shrink-0 p-2 border-b border-[var(--sep)]">
            <div role="tablist" aria-label="Inspector" className="grid grid-cols-3 gap-0.5 p-0.5 rounded-[8px] bg-[var(--hover)]">
              {([['params', 'Parameters'], ['styles', 'Styles'], ['details', 'Details']] as const).map(([id, label]) => (
                <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={cx('h-7 rounded-[6px] text-[12px] font-medium', tab === id ? 'bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep),0_1px_2px_rgba(0,0,0,.12)]' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]')}>{label}</button>
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {tab === 'params' && (<>
              <Section title="Canvas">
                <div className="grid grid-cols-4 gap-1.5 mb-2">
                  {ASPECTS.map((a) => <button key={a} type="button" aria-pressed={params.aspect === a} onClick={() => set({ aspect: a })} className={cx('h-7 rounded-[6px] text-[12px] font-medium', params.aspect === a ? 'bg-[var(--color-accent-fill)] text-white' : 'bg-[var(--hover)] hover:bg-[var(--pressed)]')}>{a}</button>)}
                  <button type="button" aria-pressed={!ASPECTS.includes(params.aspect)} onClick={() => set({ aspect: '768x1024' })} className={cx('h-7 rounded-[6px] text-[12px] font-medium', !ASPECTS.includes(params.aspect) ? 'bg-[var(--color-accent-fill)] text-white' : 'bg-[var(--hover)] hover:bg-[var(--pressed)]')}>Custom</button>
                </div>
                {!ASPECTS.includes(params.aspect) && <TextInput aria-label="Custom size, for example 768x1024" value={params.aspect} onChange={(e) => set({ aspect: e.target.value })} placeholder="768x1024" />}
                <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">{dims.width}×{dims.height} px (rounded to multiples of 64)</p>
              </Section>
              <Section title="Resolution" hint={customSize ? 'A custom size sets the resolution itself.' : `How many pixels the image has. This model was made for about ${nativeRes}×${nativeRes}.`}>
                <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Resolution">
                  {/* 0.20: the model's own size is one button ("Default (1024)"), not that plus a separate "1024". */}
                  {RESOLUTIONS.filter((r) => r.id === 0 || r.id !== nativeRes).map((r) => {
                    const on = (params.resolution ?? 0) === r.id || (r.id === 0 && params.resolution === nativeRes);
                    return <button key={r.id} type="button" role="radio" aria-checked={on} disabled={customSize} onClick={() => set({ resolution: r.id })}
                      className={cx('h-7 rounded-[6px] text-[12px] font-medium tabular-nums disabled:opacity-40', r.id === 0 && 'col-span-2', on && !customSize ? 'bg-[var(--color-accent-fill)] text-white' : 'bg-[var(--hover)] hover:bg-[var(--pressed)]')}>{r.id === 0 ? `Default (${nativeRes})` : r.label}</button>;
                  })}
                </div>
                {!customSize && resFit !== 'ok' && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)] leading-snug">{resFit === 'large'
                  ? 'Much bigger than the model was made for: slower, needs more video memory, and subjects can repeat. For a sharp big image, make it at the default size and upscale it.'
                  : 'Smaller than the model was made for: faster, but details get rough.'}</p>}
                {!customSize && <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)] tabular-nums">{(dims.width * dims.height / 1e6).toFixed(1)} megapixels</p>}
              </Section>
              <Section title="Images per run">
                <div className="grid grid-cols-4 gap-1.5">{[1, 2, 4, 8].map((n) => <button key={n} type="button" aria-pressed={params.count === n} onClick={() => set({ count: n })} className={cx('h-7 rounded-[6px] text-[12px] font-medium tabular-nums', params.count === n ? 'bg-[var(--color-accent-fill)] text-white' : 'bg-[var(--hover)] hover:bg-[var(--pressed)]')}>{n}</button>)}</div>
              </Section>
              <Section title="Negative prompt" hint="Things to leave out.">
                <TextArea rows={2} value={params.negative} onChange={(e) => set({ negative: e.target.value })} aria-label="Negative prompt" />
              </Section>
              <Section title="LoRA" hint="Optional. Small add-on models that steer style or subject.">
                <LoraPicker available={loraList} value={loras} comfyUp={comfyUp} onChange={(next) => set({ loras: next })} onGetMore={onOpenModels} />
              </Section>
              <Section title="Sampling">
                {recipeFor(params.checkpoint) && <p className="mb-2 text-[12px] text-[var(--color-text-muted)] leading-snug">This model uses fixed settings ({recipeFor(params.checkpoint)!.steps} steps, guidance {recipeFor(params.checkpoint)!.cfg}). Steps, guidance, sampler and scheduler below apply to other models.</p>}
                <SliderField label="Guidance scale (CFG)" value={params.cfg} min={1} max={20} step={0.5} onChange={(v) => set({ cfg: v })} format={(v) => v.toFixed(1)} hint="How closely the image follows the prompt. FLUX models usually want 1–4." />
                <SliderField label="Steps" value={params.steps} min={4} max={80} step={1} onChange={(v) => set({ steps: v })} hint={params.steps > 40 && params.steps > sampleDefaults.steps * 1.5
                  ? `${params.steps} steps is slow and rarely better: most pictures stop improving around ${Math.max(sampleDefaults.steps, 20)}–${Math.max(sampleDefaults.steps, 30)}. ${sampleDefaults.steps} suits this model.`
                  : `More steps add detail but take longer; ${sampleDefaults.steps} suits this model.`} />
                {/* Reference strength only matters with a reference image, so it appears once there is one. */}
                {refs.length > 0 && <SliderField label="Reference strength" value={params.denoise} min={0.1} max={1} step={0.05} onChange={(v) => set({ denoise: v })} format={(v) => `${Math.round(v * 100)}%`} hint="Higher changes more of the reference image." />}
                {(params.steps !== sampleDefaults.steps || params.cfg !== sampleDefaults.cfg) && (
                  <Btn size="sm" variant="ghost" className="mt-1" onClick={() => set({ steps: sampleDefaults.steps, cfg: sampleDefaults.cfg })}>Reset Steps and Guidance</Btn>
                )}
                <div className="grid grid-cols-2 gap-2 mt-1">
                  <label className="text-[12px]">Sampler<select aria-label="Sampler" value={params.sampler} onChange={(e) => set({ sampler: e.target.value })} className="mt-0.5 w-full h-7 px-1.5 rounded-[6px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] text-[12px]">
                    {(lists.samplers.length ? lists.samplers : [params.sampler]).map((s) => <option key={s}>{s}</option>)}</select></label>
                  <label className="text-[12px]">Scheduler<select aria-label="Scheduler" value={params.scheduler} onChange={(e) => set({ scheduler: e.target.value })} className="mt-0.5 w-full h-7 px-1.5 rounded-[6px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] text-[12px]">
                    {(lists.schedulers.length ? lists.schedulers : [params.scheduler]).map((s) => <option key={s}>{s}</option>)}</select></label>
                </div>
              </Section>
              <Section title="Sharper big images (Hires fix)" hint="Makes the picture at the model's own size, enlarges it, then redraws the details. Sharper than asking for a big size straight away, and about twice as slow.">
                <label className="flex items-center gap-2 text-[13px] mb-2"><input type="checkbox" checked={!!params.hires} onChange={(e) => set({ hires: e.target.checked })} />Use Hires fix</label>
                {params.hires && (<>
                  <SliderField label="Enlarge by" value={params.hiresScale ?? 2} min={1.25} max={3} step={0.25} onChange={(v) => set({ hiresScale: v })} format={(v) => `×${v}`} />
                  <SliderField label="Redraw strength" value={params.hiresStrength ?? 0.35} min={0.15} max={0.7} step={0.05} onChange={(v) => set({ hiresStrength: v })} format={(v) => `${Math.round(v * 100)}%`} hint="Higher adds more new detail but can change the picture." />
                  <p className="text-[12px] text-[var(--color-text-muted)] tabular-nums">Ends at {hires.width}×{hires.height}.{hires.lowered ? ` Lowered to ×${hires.scale}: this computer can draw about ${maxMegapixels(machine)} megapixels at once.` : ''}</p>
                  {hires.scale <= 1 && <p className="text-[12px] text-[var(--color-text-muted)]">This size is already as big as this computer can redraw. Pick a smaller resolution to use Hires fix.</p>}
                  {refs.length > 0 && <p className="text-[12px] text-[var(--color-text-muted)]">Not used while a start picture is attached.</p>}
                  {slowNote(machine, 'Hires fix') && <p className="text-[12px] text-[var(--color-text-muted)]">{slowNote(machine, 'Hires fix')}</p>}
                </>)}
              </Section>
              <Section title="Faces" hint="Finds the faces in each new picture and redraws them in more detail. Faces that are small in the picture gain the most.">
                <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={!!params.fixFaces} onChange={(e) => set({ fixFaces: e.target.checked })} />Fix faces after every picture</label>
                {params.fixFaces && slowNote(machine, 'each face') && <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">{slowNote(machine, 'each face')}</p>}
              </Section>
              <Section title="Seamless pattern" hint="Patterns and textures that repeat with no seams, for wallpapers, game textures and fabric.">
                <label className={cx('flex items-center gap-2 text-[13px]', !builtin && 'opacity-50')}><input type="checkbox" disabled={!builtin} checked={!!params.seamless && builtin} onChange={(e) => set({ seamless: e.target.checked })} />Make it tile seamlessly</label>
                {!builtin && <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Needs Lotus's own image engine (Settings → Engines).</p>}
              </Section>
              <Section title="Seed">
                <div className="flex items-center gap-1.5 text-[12px]">
                  {params.seed === null ? <span className="text-[var(--color-text-muted)] flex-1">Random each run</span> : <div className="flex-1"><Stepper label="Seed" value={params.seed} min={0} max={2 ** 31 - 1} onChange={(v) => set({ seed: v })} /></div>}
                  <IconBtn label="Lock a random seed" onClick={() => set({ seed: Math.floor(Math.random() * 2 ** 31) })}><Dices className="w-4 h-4" /></IconBtn>
                  {params.seed !== null && <IconBtn label="Unlock seed" onClick={() => set({ seed: null })}><X className="w-4 h-4" /></IconBtn>}
                </div>
              </Section>
            </>)}

            {tab === 'styles' && (
              <Section title="Saved styles" hint="Type @name in the prompt to insert a style's text (and its negative prompt).">
                <div className="flex gap-1.5">
                  <TextInput value={styleName} onChange={(e) => setStyleName(e.target.value)} placeholder="Style name" aria-label="Style name" />
                  <Btn size="sm" disabled={!prompt.trim() || !styleName.trim()} onClick={() => { setStyles((s) => [...s, { id: uid('sty'), name: styleName.trim(), prompt: prompt.trim(), negative: undefined }]); setStyleName(''); }}>Save</Btn>
                </div>
                <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">Saves what is typed in the prompt box.</p>
                <ul className="mt-3 space-y-1.5">
                  {styles.map((s) => (
                    <li key={s.id} className="flex items-start gap-2 p-2 rounded-[8px] bg-[var(--hover)]">
                      <span className="flex-1 min-w-0"><span className="block text-[13px] font-medium">@{handle(s)}</span><span className="block text-[12px] text-[var(--color-text-muted)] line-clamp-2">{s.prompt}</span></span>
                      <IconBtn label={`Delete style ${s.name}`} className="!w-6 !h-6" onClick={() => { const { index } = takeOut(styles, s.id); setStyles((l) => takeOut(l, s.id).rest); offerUndo(`Style “${s.name}” deleted`, () => setStyles((l) => putBack(l, s, index)), () => undefined); }}><Trash2 className="w-3.5 h-3.5" /></IconBtn>
                    </li>
                  ))}
                  {!styles.length && <p className="text-[13px] text-[var(--color-text-muted)]">No styles yet. Write the prompt text you reuse, then save it here.</p>}
                </ul>
              </Section>
            )}

            {tab === 'details' && (cur ? (
              <Section title="This image" action={<Btn size="sm" variant="ghost" onClick={() => reuse(cur)}>Reuse Settings</Btn>}>
                <p className="text-[12px] leading-snug mb-2">{cur.prompt}</p>
                {cur.note && <p className="text-[12px] text-[var(--color-text-muted)] mb-2">{cur.note}</p>}
                <KV k="Type" v={cur.kind ?? 'txt2img'} /><KV k="Size" v={cur.dimensions} /><KV k="Seed" v={<span className="inline-flex items-center gap-1 tabular-nums">{cur.seed}
                  <button type="button" className="h-5 px-1.5 rounded-[5px] text-[11px] font-medium text-[var(--color-accent-vibrant)] hover:bg-[var(--hover)]" onClick={() => { void copyText(String(cur.seed)); setSeedCopied(true); setTimeout(() => setSeedCopied(false), 1500); }}>{seedCopied ? 'Copied' : 'Copy'}</button>
                  <button type="button" className="h-5 px-1.5 rounded-[5px] text-[11px] font-medium text-[var(--color-accent-vibrant)] hover:bg-[var(--hover)]" onClick={() => set({ seed: cur.seed })} title="Lock this seed for the next pictures">{params.seed === cur.seed ? 'Locked' : 'Use'}</button></span>} /><KV k="Steps" v={cur.steps} /><KV k="CFG" v={cur.cfg} />
                {cur.sampler && <KV k="Sampler" v={cur.sampler} />}{cur.denoise !== undefined && <KV k="Strength" v={`${Math.round(cur.denoise * 100)}%`} />}
                <KV k="Model" v={<span title={cur.checkpoint}>{prettyModelName(cur.checkpoint)}</span>} />{cur.loras?.length ? <KV k="LoRA" v={cur.loras.map((l) => `${l.name} ×${l.strength}`).join(', ')} mono /> : null}<KV k="Time" v={`${cur.generationTimeSec}s`} /><KV k="Made" v={cur.timestamp} />
                {cur.negativePrompt && <KV k="Negative" v={cur.negativePrompt} />}
                <Btn size="sm" variant="danger" className="mt-3" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => deleteImage(cur)}>Delete This Image</Btn>
              </Section>
            ) : <p className="p-4 text-[13px] text-[var(--color-text-muted)]">Generate an image to see its details.</p>)}
          </div>
        </InspectorPane>
      )}

      {cur && <MaskEditor open={maskOpen} src={cur.url} showStrength={builtin} onClose={() => setMaskOpen(false)} onDone={(png, mask, strength) => { setMaskOpen(false); void g.inpaint(cur, png, prompt.trim() || cur.prompt, params, mask, strength); }} />}
      {cur && tool === 'extend' && (() => { const [w, h] = cur.dimensions.split('×').map(Number); return (
        <ExtendDialog open width={w} height={h} src={cur.url} machine={machine} onClose={() => setTool(null)} onExtend={(share) => { setTool(null); void g.outpaint(cur, share, prompt.trim() || cur.prompt, params); }} />); })()}
      {cur && tool === 'remix' && <RemixDialog open src={cur.url} prompt={prompt.trim()} onClose={() => setTool(null)} onRemix={(strength) => { setTool(null); void g.remix(cur, expand(prompt.trim()).p || cur.prompt, { ...params, negative: expand(prompt.trim()).neg }, strength); }} />}
      {cur && tool === 'rounds' && <RoundsDialog open machine={machine} onClose={() => setTool(null)} onRun={(n, a, b) => { setTool(null); void g.loopback(cur, expand(prompt.trim()).p || cur.prompt, params, n, a, b); }} />}
      {cur && tool === 'tile' && <TilePreview open src={cur.url} onClose={() => setTool(null)} />}
      {tool === 'guide' && <GuideDialog open initialKind={guideKind} cur={cur?.blob} family={builtin ? (profile?.family ?? null) : (params.checkpoint ? guessFamily(params.checkpoint) : null)} machine={machine} guideFiles={guideFiles}
        onClose={() => setTool(null)} onUse={(gd) => { setGuide(gd); setTool(null); setNotice(`${guideLabel(gd.kind)} guide added. Describe the picture and press Generate.`); }} />}
      {tool === 'sketch' && <SketchDialog open cur={cur?.blob} prompt={prompt} onClose={() => setTool(null)}
        onPaint={(b, w, h, strength) => { setTool(null); const { p, neg } = expand(prompt.trim()); void g.fromSketch(p, { ...params, negative: neg, profile: profile?.id ?? params.profile }, b, w, h, strength); }} />}
      {tool === 'areas' && <AreasDialog open cur={cur ? { url: cur.url, w: Number(cur.dimensions.split('×')[0]) || dims.width, h: Number(cur.dimensions.split('×')[1]) || dims.height } : undefined} aspect={{ w: dims.width, h: dims.height }} prompt={prompt}
        onClose={() => setTool(null)} onRun={(boxes, onCurrent, strength) => { setTool(null); const { p, neg } = expand(prompt.trim()); void g.areas(p || cur?.prompt || '', { ...params, negative: neg, profile: profile?.id ?? params.profile }, boxes, onCurrent ? cur : undefined, strength); }} />}
      {tool === 'grid' && <GridDialog open limit={gridLimit(machine)} machine={machine} samplers={lists.samplers} prompt={prompt} onClose={() => setTool(null)}
        onRun={(x, xs, y, ys) => { setTool(null); const { p, neg } = expand(prompt.trim()); void g.grid(p, { ...params, negative: neg, profile: profile?.id ?? params.profile }, x, xs, y, ys, refs[0]?.blob); }} />}
      {viewing && cur && (
        <ImageViewer
          images={g.active.versions.map((v) => ({ id: v.id, url: v.url, alt: v.prompt, name: `lotus-${v.seed}-${v.id}.png` }))}
          index={g.active.index} onIndex={g.selectVersion} onClose={() => setViewing(false)} />
      )}
    </div>
  );
};
