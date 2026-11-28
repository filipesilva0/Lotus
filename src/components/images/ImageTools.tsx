// 0.30 image tools: extend the canvas by any amount, remix from a picture, refine in rounds,
// compare settings in a grid, and see a seamless pattern tiled.

import React, { useMemo, useState } from 'react';
import { Modal } from '../common/Modal';
import { Btn, Select, TextInput, cx } from '../common/ui';
import { SliderField } from '../common/Pane';
import { CHECKER } from '../../images/canvas';
import { extendPlan, GRID_AXES, gridPlan, loopbackPlan, maxMegapixels, noSides, parseAxis, slowNote, type GridAxis, type PcFacts, type Sides } from '../../images/edit';

const pct = (v: number) => `${Math.round(v * 100)}%`;
const Note: React.FC<{ children: React.ReactNode; warn?: boolean }> = ({ children, warn }) => (
  <p className={cx('mt-2 text-[12px] leading-snug', warn ? 'text-[var(--color-warning,#b45309)]' : 'text-[var(--color-text-muted)]')}>{children}</p>
);

/** Extend the canvas outward: any share of each side, with a picture of the new shape. */
export const ExtendDialog: React.FC<{ open: boolean; onClose: () => void; width: number; height: number; src: string; machine: PcFacts | null; onExtend: (share: Sides) => void }> = ({ open, onClose, width, height, src, machine, onExtend }) => {
  const [s, setS] = useState<Sides>({ left: 0.25, top: 0, right: 0.25, bottom: 0 });
  const plan = extendPlan(width, height, s);
  const mp = (plan.width * plan.height) / 1e6;
  const limit = maxMegapixels(machine);
  const tooBig = mp > limit * 1.5;
  const set = (k: keyof Sides, v: number) => setS((x) => ({ ...x, [k]: v }));
  const scale = 180 / Math.max(plan.width, plan.height);
  return (
    <Modal open={open} onClose={onClose} title="Extend the canvas"
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={noSides(s) || tooBig} onClick={() => onExtend(s)}>Extend</Btn></>}>
      <div className="flex gap-5 items-start">
        <div className="flex-1 min-w-0">
          {(['left', 'right', 'top', 'bottom'] as const).map((k) => (
            <SliderField key={k} label={k[0].toUpperCase() + k.slice(1)} value={s[k]} min={0} max={1} step={0.05} onChange={(v) => set(k, v)} format={pct} />
          ))}
          <div className="flex gap-1.5 mt-1">
            <Btn size="sm" variant="ghost" onClick={() => setS({ left: 0.15, top: 0.15, right: 0.15, bottom: 0.15 })}>All Sides</Btn>
            <Btn size="sm" variant="ghost" onClick={() => setS({ left: 0.5, top: 0, right: 0.5, bottom: 0 })}>Wider</Btn>
            <Btn size="sm" variant="ghost" onClick={() => setS({ left: 0, top: 0.5, right: 0, bottom: 0.5 })}>Taller</Btn>
          </div>
        </div>
        <div className="shrink-0 w-[200px] flex flex-col items-center">
          <div className="relative rounded-[6px] bg-[var(--hover)] shadow-[inset_0_0_0_1px_var(--sep)]" style={{ width: plan.width * scale, height: plan.height * scale }}>
            <img src={src} alt="" className="absolute rounded-[3px]" style={{ left: plan.pad.left * scale, top: plan.pad.top * scale, width: width * scale, height: height * scale }} />
          </div>
          <p className="mt-2 text-[12px] tabular-nums text-[var(--color-text-muted)]">{width}×{height} → {plan.width}×{plan.height}</p>
        </div>
      </div>
      <Note>Describe what should fill the new space in the prompt box (or leave the picture's own prompt). Lotus draws only the new area and blends the join.</Note>
      {tooBig && <Note warn>{plan.width}×{plan.height} is more than this computer can draw at once (about {limit} megapixels). Extend less, or extend in two steps and upscale at the end.</Note>}
      {!tooBig && slowNote(machine, 'extending') && <Note>{slowNote(machine, 'extending')}</Note>}
    </Modal>
  );
};

/** Remix: start from this picture with the prompt in the box, changing as much as the slider says. */
export const RemixDialog: React.FC<{ open: boolean; onClose: () => void; src: string; prompt: string; onRemix: (strength: number) => void }> = ({ open, onClose, src, prompt, onRemix }) => {
  const [strength, setStrength] = useState(0.5);
  return (
    <Modal open={open} onClose={onClose} title="Remix from this picture"
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" onClick={() => onRemix(strength)}>Remix</Btn></>}>
      <div className="flex gap-4 items-start">
        <img src={src} alt="" className="w-28 h-28 object-cover rounded-[8px] shrink-0" />
        <div className="flex-1 min-w-0">
          <SliderField label="How much to change" value={strength} min={0.1} max={0.95} step={0.05} onChange={setStrength} format={pct}
            hint="Low keeps the picture and changes the details; high keeps only its layout and colours." />
          <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">Prompt: {prompt ? `“${prompt.slice(0, 160)}${prompt.length > 160 ? '…' : ''}”` : 'the picture’s own prompt'}. Type a new one in the prompt box to steer it.</p>
        </div>
      </div>
    </Modal>
  );
};

/** Refine in rounds (loopback): each round starts from the last result and changes a little more. */
export const RoundsDialog: React.FC<{ open: boolean; onClose: () => void; machine: PcFacts | null; onRun: (rounds: number, start: number, grow: number) => void }> = ({ open, onClose, machine, onRun }) => {
  const [rounds, setRounds] = useState(4);
  const [start, setStart] = useState(0.3);
  const [grow, setGrow] = useState(0.05);
  const plan = loopbackPlan(rounds, start, grow);
  return (
    <Modal open={open} onClose={onClose} title="Refine in rounds"
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" onClick={() => onRun(rounds, start, grow)}>Start {rounds} Rounds</Btn></>}>
      <SliderField label="Rounds" value={rounds} min={2} max={8} step={1} onChange={setRounds} />
      <SliderField label="First round changes" value={start} min={0.05} max={0.8} step={0.05} onChange={setStart} format={pct} />
      <SliderField label="Each round changes more by" value={grow} min={0} max={0.15} step={0.01} onChange={setGrow} format={pct} />
      <Note>Strength per round: {plan.map(pct).join(', ')}. Every round is kept as a version, so you can pick the one you like.</Note>
      {slowNote(machine, 'each round') && <Note>{slowNote(machine, 'each round')}</Note>}
    </Modal>
  );
};

/** Compare settings in a grid: pick one or two settings and their values. */
export const GridDialog: React.FC<{ open: boolean; onClose: () => void; limit: number; machine: PcFacts | null; samplers: string[]; prompt: string;
  onRun: (x: GridAxis, xs: (number | string)[], y: GridAxis | null, ys: (number | string)[]) => void }> = ({ open, onClose, limit, machine, samplers, prompt, onRun }) => {
  const [x, setX] = useState<GridAxis>('steps');
  const [xText, setXText] = useState('10, 20, 30');
  const [y, setY] = useState<GridAxis | ''>('cfg');
  const [yText, setYText] = useState('3, 5, 7');
  const example = (a: GridAxis) => (a === 'sampler' && samplers.length ? samplers.slice(0, 3).join(', ') : GRID_AXES.find((g) => g.id === a)!.example);
  const result = useMemo(() => {
    const px = parseAxis(x, xText);
    if ('error' in px) return { error: px.error };
    const py = y ? parseAxis(y, yText) : { values: [] as (number | string)[] };
    if ('error' in py) return { error: py.error };
    const g = gridPlan(x, px.values, y || null, py.values, limit);
    if ('error' in g) return { error: g.error };
    return { xs: px.values, ys: py.values, n: g.cells.length };
  }, [x, xText, y, yText, limit]);
  const pick = (v: GridAxis, setText: (t: string) => void, set: (a: GridAxis) => void) => { set(v); setText(example(v)); };
  return (
    <Modal open={open} onClose={onClose} title="Compare settings in a grid"
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" disabled={'error' in result || !prompt.trim()} onClick={() => { if (!('error' in result)) onRun(x, result.xs!, y || null, result.ys!); }}>Make Grid{'n' in result ? ` (${result.n})` : ''}</Btn></>}>
      <p className="text-[12px] text-[var(--color-text-muted)] mb-3 leading-snug">Every picture uses the prompt in the box and the same seed, so only these settings differ. You get a labelled grid, plus each picture on its own.</p>
      <div className="grid grid-cols-[110px_1fr] gap-2 items-center text-[13px]">
        <span>Across</span>
        <div className="flex gap-1.5"><div className="w-40 shrink-0"><Select aria-label="Setting across" value={x} onChange={(e) => pick(e.target.value as GridAxis, setXText, setX)}>{GRID_AXES.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</Select></div>
          <TextInput aria-label="Values across" value={xText} onChange={(e) => setXText(e.target.value)} placeholder={example(x)} /></div>
        <span>Down</span>
        <div className="flex gap-1.5"><div className="w-40 shrink-0"><Select aria-label="Setting down" value={y} onChange={(e) => { const v = e.target.value as GridAxis | ''; if (v) pick(v, setYText, (a) => setY(a)); else setY(''); }}>
          <option value="">Nothing (one row)</option>{GRID_AXES.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</Select></div>
          {y && <TextInput aria-label="Values down" value={yText} onChange={(e) => setYText(e.target.value)} placeholder={example(y)} />}</div>
      </div>
      {'error' in result ? <Note warn>{result.error}</Note> : <Note>{result.n} pictures. This computer can make up to {limit} in one grid.</Note>}
      {!prompt.trim() && <Note warn>Type a prompt in the prompt box first.</Note>}
      {slowNote(machine, 'every picture of the grid') && <Note>{slowNote(machine, 'every picture of the grid')}</Note>}
    </Modal>
  );
};

/** A seamless pattern shown tiled 3×3, so the joins (or the lack of them) are easy to see. */
export const TilePreview: React.FC<{ open: boolean; onClose: () => void; src: string }> = ({ open, onClose, src }) => (
  <Modal open={open} onClose={onClose} title="Tiled preview" wide footer={<Btn variant="primary" onClick={onClose}>Done</Btn>}>
    <div className="w-full aspect-square max-h-[60vh] mx-auto rounded-[8px]" style={{ ...CHECKER, backgroundImage: `url(${src})`, backgroundSize: '33.333% 33.333%', backgroundRepeat: 'repeat' }} role="img" aria-label="The pattern repeated three times across and down" />
    <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">The same picture repeated. A seamless pattern shows no lines where the copies meet.</p>
  </Modal>
);
