// 0.31 Guided images: the guide window (pose, depth, sketch, outlines), Colour Sketch and Areas.
// The pictures are made in images/guideCanvas.ts, the finders run in images/detect.ts and
// images/depth.ts, and the runs are in hooks/useGallery.ts.

import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, Undo2, Eraser, ImageIcon, Upload, UserPlus } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Btn, Checkbox, ColorWell, Segmented, Select, Slider, TextInput, cx } from '../common/ui';
import { SliderField } from '../common/Pane';
import { loadBitmap, toPng } from '../../images/canvas';
import { outlinesOf, poseImage, sizeOfBlob, sketchGuide } from '../../images/guideCanvas';
import { AREA_STRENGTH, GUIDE_KINDS, GUIDE_STRENGTH, guideCostNote, guideSupport, guideToolFor, MAX_AREAS, NO_GUIDES, POSE_COLOURS, POSE_LIMBS, POSE_POINTS, POSE_PRESETS, posePoints, SKETCH_STRENGTH, type AreaBox, type GuideKind, type Skeleton } from '../../images/guides';
import { IMAGE_TOOLS } from '../../images/tools';
import type { PcFacts } from '../../images/edit';
import type { ImageFamily } from '../../models/imageProfiles';
import type { ActiveGuide } from '../../hooks/useGallery';
import { uid } from '../../lib/persist';

const pct = (v: number) => `${Math.round(v * 100)}%`;
const Note: React.FC<{ children: React.ReactNode; warn?: boolean }> = ({ children, warn }) => (
  <p className={cx('mt-2 text-[12px] leading-snug', warn ? 'text-[var(--color-warning,#b45309)]' : 'text-[var(--color-text-muted)]')}>{children}</p>
);
type Shape = 'tall' | 'square' | 'wide';
const SHAPES: { id: Shape; label: string }[] = [{ id: 'tall', label: 'Tall' }, { id: 'square', label: 'Square' }, { id: 'wide', label: 'Wide' }];
const shapeSize = (s: Shape): { w: number; h: number } => (s === 'tall' ? { w: 512, h: 768 } : s === 'wide' ? { w: 768, h: 512 } : { w: 640, h: 640 });

interface Pic { blob: Blob; url: string; w: number; h: number }
const picOf = async (blob: Blob): Promise<Pic> => ({ blob, url: URL.createObjectURL(blob), ...(await sizeOfBlob(blob)) });

/** "Use the current picture" and "Choose a picture…", for the tools that start from a picture. */
const PictureSource: React.FC<{ cur?: Blob; onPick: (b: Blob) => void; label?: string }> = ({ cur, onPick, label = 'Choose a Picture…' }) => {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex gap-1.5 flex-wrap">
      {cur && <Btn size="sm" icon={<ImageIcon className="w-3.5 h-3.5" />} onClick={() => onPick(cur)}>Use the Current Picture</Btn>}
      <Btn size="sm" icon={<Upload className="w-3.5 h-3.5" />} onClick={() => input.current?.click()}>{label}</Btn>
      <input ref={input} type="file" accept="image/*" className="hidden" aria-label={label} onChange={(e) => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ''; }} />
    </div>
  );
};

// ── A page to draw on ────────────────────────────────────────────────────

export interface DrawPadHandle { toBlob: () => Promise<Blob>; dirty: boolean }
/**
 * A page to draw on with the mouse, a pen or a finger. 'lines' draws dark lines on a white page
 * (optionally over a faint picture to trace); 'colour' paints with any colour, starting from white or
 * from a picture.
 */
export const DrawPad = forwardRef<DrawPadHandle, { w: number; h: number; mode: 'lines' | 'colour'; colour?: string; brush: number; erase?: boolean; under?: string; start?: Blob | null; onDirty?: (d: boolean) => void }>(
  ({ w, h, mode, colour = '#111', brush, erase, under, start, onDirty }, ref) => {
    const c = useRef<HTMLCanvasElement>(null);
    const last = useRef<{ x: number; y: number } | null>(null);
    const undo = useRef<ImageData[]>([]);
    const [dirty, setDirty] = useState(false);
    const mark = (d: boolean) => { setDirty(d); onDirty?.(d); };
    const page = mode === 'lines' ? 'rgba(0,0,0,0)' : '#ffffff';
    useEffect(() => {
      const cv = c.current; if (!cv) return;
      cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d')!;
      ctx.fillStyle = page; ctx.clearRect(0, 0, w, h); ctx.fillRect(0, 0, w, h);
      undo.current = [];
      mark(false);
      if (start) void loadBitmap(start).then((bmp) => { ctx.drawImage(bmp, 0, 0, w, h); bmp.close(); });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [w, h, mode, start]);
    useImperativeHandle(ref, () => ({
      dirty,
      toBlob: async () => {
        const out = document.createElement('canvas'); out.width = w; out.height = h;
        const ctx = out.getContext('2d')!;
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(c.current!, 0, 0);
        return toPng(out);
      },
    }), [dirty, w, h]);
    const at = (e: React.PointerEvent) => { const r = c.current!.getBoundingClientRect(); const k = w / r.width; return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k, k }; };
    const stroke = (e: React.PointerEvent) => {
      const p = at(e), ctx = c.current!.getContext('2d')!;
      ctx.globalCompositeOperation = erase && mode === 'lines' ? 'destination-out' : 'source-over';
      ctx.strokeStyle = erase ? '#ffffff' : colour; ctx.lineWidth = brush; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const from = last.current ?? p;
      ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(p.x + 0.01, p.y); ctx.stroke();
      last.current = p;
      if (!dirty) mark(true);
    };
    return (
      <div className="relative inline-block max-w-full select-none touch-none rounded-[8px] overflow-hidden shadow-[inset_0_0_0_1px_var(--sep)]" style={{ aspectRatio: `${w} / ${h}`, height: 'min(42vh, 480px)', background: mode === 'lines' ? '#fff' : undefined }}>
        {under && <img src={under} alt="" className="absolute inset-0 w-full h-full object-cover opacity-30 pointer-events-none" draggable={false} />}
        <canvas ref={c} aria-label={mode === 'lines' ? 'Sketch page' : 'Colour sketch page'} className="absolute inset-0 w-full h-full" style={{ cursor: 'crosshair' }}
          onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); const ctx = c.current!.getContext('2d')!; undo.current = [...undo.current.slice(-19), ctx.getImageData(0, 0, w, h)]; last.current = null; stroke(e); }}
          onPointerMove={(e) => { if (e.buttons) stroke(e); }}
          onPointerUp={() => { last.current = null; }} />
        <div className="absolute right-1.5 top-1.5 flex gap-1">
          <Btn size="sm" variant="secondary" aria-label="Undo the last line" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => { const d = undo.current.pop(); if (d) c.current!.getContext('2d')!.putImageData(d, 0, 0); if (!undo.current.length) mark(false); }}>Undo</Btn>
          <Btn size="sm" variant="secondary" aria-label="Clear the page" onClick={() => { const ctx = c.current!.getContext('2d')!; ctx.clearRect(0, 0, w, h); ctx.fillStyle = page; ctx.fillRect(0, 0, w, h); undo.current = []; mark(false); }}>Clear</Btn>
        </div>
      </div>
    );
  });
DrawPad.displayName = 'DrawPad';

// ── The pose maker ───────────────────────────────────────────────────────

/** Stick figures with points you can drag, over the photo they came from (if any). */
export const PoseMaker: React.FC<{ people: Skeleton[]; onChange: (p: Skeleton[]) => void; w: number; h: number; under?: string }> = ({ people, onChange, w, h, under }) => {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ p: number; i: number } | null>(null);
  const move = (e: React.PointerEvent) => {
    if (!drag.current || !svg.current) return;
    const r = svg.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    const { p, i } = drag.current;
    onChange(people.map((sk, k) => (k === p ? sk.map((pt, j) => (j === i ? { x, y } : pt)) : sk)));
  };
  return (
    <div className="relative inline-block max-w-full rounded-[8px] overflow-hidden bg-black" style={{ aspectRatio: `${w} / ${h}`, height: 'min(42vh, 480px)' }}>
      {under && <img src={under} alt="" className="absolute inset-0 w-full h-full object-cover opacity-45 pointer-events-none" draggable={false} />}
      <svg ref={svg} viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 w-full h-full touch-none" role="img" aria-label="Pose: drag a point to move it"
        onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerLeave={() => { drag.current = null; }}>
        {people.map((sk, p) => (
          <g key={p}>
            {POSE_LIMBS.map(([a, b], k) => { const A = sk[a], B = sk[b]; return A && B ? <line key={k} x1={A.x * 1000} y1={A.y * 1000} x2={B.x * 1000} y2={B.y * 1000} stroke={POSE_COLOURS[k]} strokeOpacity={0.8} strokeWidth={9} strokeLinecap="round" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 7 }} /> : null; })}
            {sk.map((pt, i) => (pt ? (
              <circle key={i} cx={pt.x * 1000} cy={pt.y * 1000} r={14} fill={POSE_COLOURS[i]} stroke="#fff" strokeWidth={2} vectorEffect="non-scaling-stroke" className="cursor-grab"
                onPointerDown={(e) => { (e.target as Element).setPointerCapture?.(e.pointerId); drag.current = { p, i }; }}>
                <title>{POSE_POINTS[i]}</title>
              </circle>
            ) : null))}
          </g>
        ))}
      </svg>
    </div>
  );
};

// ── The guide window ─────────────────────────────────────────────────────

export const GuideDialog: React.FC<{
  open: boolean; onClose: () => void; cur?: Blob; family: ImageFamily | null; machine: PcFacts | null; guideFiles: string[];
  initialKind?: GuideKind; onUse: (g: ActiveGuide) => void;
}> = ({ open, onClose, cur, family, machine, guideFiles, initialKind = 'pose', onUse }) => {
  const [kind, setKind] = useState<GuideKind>(initialKind);
  const [how, setHow] = useState<'picture' | 'draw'>('picture');
  const [src, setSrc] = useState<Pic | null>(null);
  const [people, setPeople] = useState<Skeleton[]>([]);
  const [shape, setShape] = useState<Shape>('tall');
  const [detail, setDetail] = useState(0.1);
  const [strength, setStrength] = useState(GUIDE_STRENGTH[initialKind]);
  const [follow, setFollow] = useState(true);
  const [file, setFile] = useState('');
  const [made, setMade] = useState<Pic | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const pad = useRef<DrawPadHandle>(null);
  const [drawn, setDrawn] = useState(false);
  const stop = useRef<AbortController | null>(null);

  useEffect(() => { setStrength(GUIDE_STRENGTH[kind]); setMade(null); setErr(null); setNote(''); }, [kind]);
  useEffect(() => () => stop.current?.abort(), []);
  const canDraw = kind === 'pose' || kind === 'sketch';
  const drawing = canDraw && how === 'draw';
  const pageSize = src && !drawing ? { w: src.w, h: src.h } : src && kind === 'pose' ? { w: src.w, h: src.h } : shapeSize(shape);
  const support = family ? guideSupport(family) : 'none';
  const tool = family ? guideToolFor(family, kind) : null;

  const work = async <T,>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
    stop.current?.abort();
    const c = new AbortController(); stop.current = c;
    setBusy(true); setErr(null);
    try { return await fn(c.signal); }
    catch (e) { if (!c.signal.aborted) setErr((e as Error).message); return undefined; }
    finally { setBusy(false); setNote(''); }
  };
  const pick = async (b: Blob) => {
    const pic = await picOf(b);
    setSrc(pic); setMade(null);
    if (kind === 'pose') {
      setHow('draw');
      const found = await work(async (signal) => (await import('../../images/detect')).findPoses(b, setNote, signal));
      if (found) {
        setPeople(found);
        if (!found.length) setErr('Lotus found nobody in this picture. Pick a preset below and drag the points instead.');
      }
    }
  };
  // Outlines are quick: they update as the detail slider moves.
  useEffect(() => {
    if (kind !== 'edges' || !src) return;
    const t = setTimeout(() => { void outlinesOf(src.blob, detail).then(picOf).then(setMade); }, 150);
    return () => clearTimeout(t);
  }, [kind, src, detail]);

  const build = async (): Promise<Pic | null> => {
    if (kind === 'edges') return made;
    if (kind === 'depth') {
      if (made) return made;
      if (!src) return null;
      const d = await work(async (signal) => (await import('../../images/depth')).depthMap(src.blob, { note: setNote, signal }));
      if (!d) return null;
      const p = await picOf(d); setMade(p); return p;
    }
    if (kind === 'pose') {
      if (!posePoints(people)) return null;
      return picOf(await poseImage(people, pageSize.w, pageSize.h));
    }
    if (drawing) return pad.current?.dirty ? picOf(await sketchGuide(await pad.current.toBlob())) : null;
    return src ? picOf(await sketchGuide(src.blob)) : null;
  };
  const use = async () => {
    const g = await build();
    if (!g) return;
    onUse({ kind, image: g.blob, url: g.url, w: g.w, h: g.h, strength, followShape: follow, file: file || undefined });
  };
  const ready = kind === 'pose' ? posePoints(people) > 0 : kind === 'edges' ? !!made : kind === 'depth' ? !!src : drawing ? drawn : !!src;
  const ownOnly = support === 'own-file';
  const noFile = ownOnly && !file;

  return (
    <Modal open={open} onClose={onClose} title="Guide the picture" wide
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn>
        {kind === 'depth' && src && !made && <Btn disabled={busy} onClick={() => void build()}>Read the Depth</Btn>}
        <Btn variant="primary" disabled={!ready || busy || support === 'none' || noFile} onClick={() => void use()}>Use This Guide</Btn></>}>
      <Segmented label="Kind of guide" value={kind} onChange={setKind} options={GUIDE_KINDS.map((k) => ({ id: k.id, label: k.label }))} />
      <Note>{GUIDE_KINDS.find((k) => k.id === kind)!.hint}</Note>
      <div className="mt-3 flex gap-5 items-start flex-wrap">
        <div className="min-w-0 flex-1 basis-[340px]">
          {canDraw && <div className="mb-2"><Segmented label="Start from" value={how} onChange={setHow} options={[{ id: 'picture', label: kind === 'pose' ? 'A Photo' : 'A Drawing' }, { id: 'draw', label: kind === 'pose' ? 'Pose It Myself' : 'Draw It Here' }]} /></div>}
          {(!drawing || kind === 'pose') && <PictureSource cur={cur} onPick={(b) => void pick(b)} label={kind === 'sketch' ? 'Choose a Drawing…' : 'Choose a Picture…'} />}
          {drawing && !src && <div className="mt-2 flex items-center gap-2 text-[12px]"><span>Shape</span><Segmented label="Shape" value={shape} onChange={setShape} options={SHAPES} /></div>}
          <div className="mt-3">
            {kind === 'pose' && how === 'draw' && (
              <>
                <PoseMaker people={people} onChange={setPeople} w={pageSize.w} h={pageSize.h} under={src?.url} />
                <div className="mt-2 flex gap-1.5 flex-wrap items-center">
                  {POSE_PRESETS.map((p) => <Btn key={p.id} size="sm" variant="ghost" onClick={() => setPeople([p.pose.map((x) => (x ? { ...x } : null))])}>{p.label}</Btn>)}
                  <Btn size="sm" variant="ghost" icon={<UserPlus className="w-3.5 h-3.5" />} disabled={people.length >= 4} onClick={() => setPeople((l) => [...l, POSE_PRESETS[0].pose.map((x) => (x ? { x: Math.min(1, x.x * 0.6 + (l.length % 2 ? 0.05 : 0.4)), y: x.y } : null))])}>Add a Person</Btn>
                  {people.length > 0 && <Btn size="sm" variant="ghost" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => setPeople((l) => l.slice(0, -1))}>Remove the Last</Btn>}
                </div>
              </>
            )}
            {kind === 'pose' && how === 'picture' && src && <img src={src.url} alt="The photo to copy the pose from" className="max-h-[40vh] rounded-[8px]" />}
            {kind === 'sketch' && how === 'draw' && <DrawPad ref={pad} w={pageSize.w} h={pageSize.h} mode="lines" brush={6} under={src?.url} onDirty={setDrawn} />}
            {kind === 'sketch' && how === 'picture' && src && <img src={src.url} alt="The drawing to follow" className="max-h-[40vh] rounded-[8px]" />}
            {(kind === 'depth' || kind === 'edges') && src && (
              <div className="flex gap-2 items-start">
                <img src={src.url} alt="The picture" className="max-h-[34vh] max-w-[48%] rounded-[8px]" />
                {made && <img src={made.url} alt={kind === 'depth' ? 'Its depth: near is white, far is black' : 'Its outlines'} className="max-h-[34vh] max-w-[48%] rounded-[8px]" />}
              </div>
            )}
            {kind === 'edges' && src && <div className="mt-2 max-w-[320px]"><SliderField label="Detail" value={detail} min={0.03} max={0.25} step={0.01} onChange={setDetail} format={pct} hint="More keeps small details too; less keeps only the main shapes." /></div>}
          </div>
          {note && <Note>{note}</Note>}
          {err && <Note warn>{err}</Note>}
        </div>
        <div className="w-[240px] shrink-0">
          <SliderField label="How closely to follow it" value={strength} min={0.3} max={1.5} step={0.05} onChange={setStrength} format={pct} hint="100% follows the guide fully. Lower gives the model more freedom." />
          <Checkbox checked={follow} onChange={setFollow} label="Make the picture the guide’s shape" />
          <div className="mt-3 text-[12px]">
            <label className="block mb-1">Guide model</label>
            <Select aria-label="Guide model" value={file} onChange={(e) => setFile(e.target.value)}>
              {!ownOnly && <option value="">{tool ? `Lotus’s (${IMAGE_TOOLS[tool].mb >= 1000 ? `${(IMAGE_TOOLS[tool].mb / 1000).toFixed(1)} GB` : `${IMAGE_TOOLS[tool].mb} MB`}, downloads once)` : 'Lotus’s'}</option>}
              {ownOnly && <option value="">Pick a guide file…</option>}
              {guideFiles.map((f) => <option key={f} value={f}>{f}</option>)}
            </Select>
          </div>
          {support === 'none' && <Note warn>{NO_GUIDES}</Note>}
          {ownOnly && !guideFiles.length && <Note warn>Z-Image needs a Z-Image guide file. Add it in Settings › Models as a Guide (ControlNet).</Note>}
          {family && guideCostNote(family, machine) && <Note>{guideCostNote(family, machine)}</Note>}
          <Note>Guides are pictures too: a pose is a stick figure, depth is a grey picture, a sketch is lines. Lotus keeps the guide next to the pictures it made.</Note>
        </div>
      </div>
    </Modal>
  );
};

// ── Colour Sketch ────────────────────────────────────────────────────────

const PALETTE = ['#1d2b53', '#7e2553', '#008751', '#ab5236', '#5f574f', '#c2c3c7', '#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#83769c', '#ff77a8', '#ffccaa', '#6b4f3a', '#000000'];

/** Paint rough colours where they should go; Lotus turns them into a picture that follows the prompt. */
export const SketchDialog: React.FC<{ open: boolean; onClose: () => void; cur?: Blob; prompt: string; onPaint: (sketch: Blob, w: number, h: number, strength: number) => void }> = ({ open, onClose, cur, prompt, onPaint }) => {
  const [shape, setShape] = useState<Shape>('square');
  const [colour, setColour] = useState('#29adff');
  const [brush, setBrush] = useState(40);
  const [strength, setStrength] = useState(SKETCH_STRENGTH);
  const [start, setStart] = useState<Pic | null>(null);
  const [dirty, setDirty] = useState(false);
  const pad = useRef<DrawPadHandle>(null);
  const size = start ? { w: Math.round(start.w * Math.min(1, 768 / Math.max(start.w, start.h))), h: Math.round(start.h * Math.min(1, 768 / Math.max(start.w, start.h))) } : shapeSize(shape);
  return (
    <Modal open={open} onClose={onClose} title="Colour sketch" wide
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={!(dirty || start) || !prompt.trim()} onClick={() => void pad.current?.toBlob().then((b) => onPaint(b, size.w, size.h, strength))}>Paint It</Btn></>}>
      <div className="flex gap-5 items-start flex-wrap">
        <div className="min-w-0">
          <DrawPad ref={pad} w={size.w} h={size.h} mode="colour" colour={colour} brush={brush} start={start?.blob} onDirty={setDirty} />
        </div>
        <div className="w-[240px] shrink-0">
          <div className="grid grid-cols-8 gap-1 mb-2" role="radiogroup" aria-label="Colour">
            {PALETTE.map((c) => <button key={c} type="button" role="radio" aria-checked={colour === c} aria-label={c} onClick={() => setColour(c)} className={cx('w-6 h-6 rounded-[5px] shadow-[inset_0_0_0_1px_rgba(0,0,0,.15)]', colour === c && 'ring-2 ring-[var(--color-accent-vibrant)] ring-offset-1')} style={{ background: c }} />)}
          </div>
          <div className="flex items-center gap-2 mb-2 text-[12px]"><ColorWell value={colour} onChange={setColour} label="Any colour" /><span>Any colour</span>
            <Btn size="sm" variant="ghost" icon={<Eraser className="w-3.5 h-3.5" />} onClick={() => setColour('#ffffff')}>White</Btn></div>
          <div className="mb-3 text-[12px]"><span>Brush</span><Slider value={brush} min={6} max={160} step={1} onChange={setBrush} label="Brush size" /></div>
          {!start && <div className="mb-3 flex items-center gap-2 text-[12px]"><span>Shape</span><Segmented label="Shape" value={shape} onChange={setShape} options={SHAPES} /></div>}
          <PictureSource cur={cur} onPick={(b) => void picOf(b).then(setStart)} label="Start From a Picture…" />
          {start && <Btn size="sm" variant="ghost" className="mt-1" onClick={() => setStart(null)}>Start From a Blank Page</Btn>}
          <div className="mt-3"><SliderField label="How much to change" value={strength} min={0.4} max={0.95} step={0.05} onChange={setStrength} format={pct} hint="Lower keeps your shapes and colours closely; higher keeps only where the colours are." /></div>
          <Note>Big blobs are enough: blue at the top for sky, green below for grass. Describe the picture in the prompt box. Works with every image model.</Note>
          {!prompt.trim() && <Note warn>Type a prompt in the prompt box first.</Note>}
        </div>
      </div>
    </Modal>
  );
};

// ── Areas with their own prompt ──────────────────────────────────────────

/** Draw boxes on the picture and give each its own words ("a red car" here, "a lighthouse" there). */
export const AreasDialog: React.FC<{ open: boolean; onClose: () => void; cur?: { url: string; w: number; h: number }; aspect: { w: number; h: number }; prompt: string;
  onRun: (boxes: AreaBox[], onCurrent: boolean, strength: number) => void }> = ({ open, onClose, cur, aspect, prompt, onRun }) => {
  const [onCurrent, setOnCurrent] = useState(!!cur);
  const [boxes, setBoxes] = useState<AreaBox[]>([]);
  const [strength, setStrength] = useState(AREA_STRENGTH);
  const [draft, setDraft] = useState<AreaBox | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const from = useRef<{ x: number; y: number } | null>(null);
  const size = onCurrent && cur ? { w: cur.w, h: cur.h } : aspect;
  const live = boxes.filter((b) => b.prompt.trim()).length;
  const pt = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
  const colours = useMemo(() => ['#ff004d', '#29adff', '#00e436', '#ffa300', '#83769c', '#ff77a8'], []);
  return (
    <Modal open={open} onClose={onClose} title="Areas with their own prompt" wide
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={!live || (!onCurrent && !prompt.trim())} onClick={() => onRun(boxes, onCurrent && !!cur, strength)}>{onCurrent && cur ? 'Redraw These Areas' : 'Make the Picture'}</Btn></>}>
      {cur && <div className="mb-3"><Segmented label="Picture" value={onCurrent ? 'cur' : 'new'} onChange={(v) => setOnCurrent(v === 'cur')} options={[{ id: 'cur', label: 'On the Current Picture' }, { id: 'new', label: 'A New Picture' }]} /></div>}
      <div className="flex gap-5 items-start flex-wrap">
        <div ref={box} className="relative max-w-full rounded-[8px] overflow-hidden bg-[var(--hover)] shadow-[inset_0_0_0_1px_var(--sep)] touch-none select-none" style={{ aspectRatio: `${size.w} / ${size.h}`, height: 'min(46vh, 480px)', cursor: 'crosshair' }}
          role="img" aria-label="Drag on the picture to draw an area"
          onPointerDown={(e) => { if (boxes.length >= MAX_AREAS) return; (e.target as HTMLElement).setPointerCapture(e.pointerId); from.current = pt(e); setDraft({ id: uid('area'), ...from.current, w: 0, h: 0, prompt: '' }); }}
          onPointerMove={(e) => { if (!from.current || !draft) return; const p = pt(e); setDraft({ ...draft, x: Math.min(p.x, from.current.x), y: Math.min(p.y, from.current.y), w: Math.abs(p.x - from.current.x), h: Math.abs(p.y - from.current.y) }); }}
          onPointerUp={() => { if (draft && draft.w > 0.03 && draft.h > 0.03) setBoxes((l) => [...l, draft]); setDraft(null); from.current = null; }}>
          {onCurrent && cur && <img src={cur.url} alt="" className="absolute inset-0 w-full h-full object-cover pointer-events-none" draggable={false} />}
          {[...boxes, ...(draft ? [draft] : [])].map((b, i) => (
            <div key={b.id} className="absolute rounded-[4px] pointer-events-none" style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%`, boxShadow: `inset 0 0 0 2px ${colours[i % colours.length]}`, background: `${colours[i % colours.length]}22` }}>
              <span className="absolute left-1 top-1 text-[11px] font-semibold px-1 rounded-[3px] text-white" style={{ background: colours[i % colours.length] }}>{i + 1}</span>
            </div>
          ))}
        </div>
        <div className="flex-1 min-w-[240px]">
          {!boxes.length && <Note>Drag on the picture to draw an area, then say what goes there. Up to {MAX_AREAS} areas.</Note>}
          <ol className="space-y-1.5">
            {boxes.map((b, i) => (
              <li key={b.id} className="flex items-center gap-1.5">
                <span className="w-5 h-5 shrink-0 rounded-[4px] text-[11px] font-semibold text-white inline-flex items-center justify-center" style={{ background: colours[i % colours.length] }}>{i + 1}</span>
                <TextInput aria-label={`What goes in area ${i + 1}`} placeholder="What goes here, e.g. a red umbrella" value={b.prompt} onChange={(e) => setBoxes((l) => l.map((x) => (x.id === b.id ? { ...x, prompt: e.target.value } : x)))} />
                <Btn size="sm" variant="ghost" aria-label={`Remove area ${i + 1}`} icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => setBoxes((l) => l.filter((x) => x.id !== b.id))} />
              </li>
            ))}
          </ol>
          {boxes.length > 0 && boxes.length < MAX_AREAS && <Note><Plus className="inline w-3 h-3" /> Drag again to add another area.</Note>}
          <div className="mt-3 max-w-[280px]"><SliderField label="How much each area changes" value={strength} min={0.4} max={0.95} step={0.05} onChange={setStrength} format={pct} hint="Higher draws each area more freely; lower keeps more of what was there." /></div>
          <Note>{onCurrent && cur ? 'Each area is redrawn with its own words and blended in; the rest of the picture stays.' : 'Lotus makes the whole picture from the prompt box first, then redraws each area with its own words.'}</Note>
          {!onCurrent && !prompt.trim() && <Note warn>Type the main prompt in the prompt box first (the scene and its style).</Note>}
        </div>
      </div>
    </Modal>
  );
};

