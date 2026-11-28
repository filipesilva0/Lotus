// 0.28.0: choose a model's size before downloading it. Reads every size a Hugging Face GGUF model comes
// in (hf_inspect), and shows for each one the file size, how good it is, how much memory it needs and
// whether it fits this PC: Fits well, Will be slow or Won't fit. The size Lotus suggests comes first.

import React, { useEffect, useState } from 'react';
import { Check, Download, Eye } from 'lucide-react';
import { Modal } from '../common/Modal';
import { Banner, Btn, Spinner, cx } from '../common/ui';
import { rpc } from '../../lib/core';
import { fmtSize, installCustomModel, useBuiltins } from '../../lib/builtins';
import { quantNeedGb, quantQuality, sizeFit, SIZE_FIT_LABEL, type QuantOption, type SizeFit } from '../../models/library';

export interface HfInspect { repo: string; quants: QuantOption[]; mmprojBytes: number; vision: boolean; licence?: string; suggested?: string; noGguf: boolean; safetensors: boolean }

const FIT_TONE: Record<SizeFit, string> = { good: 'text-[var(--c-green)]', slow: 'text-[var(--c-orange)]', no: 'text-[var(--c-red)]' };

export const SizePicker: React.FC<{
  /** What to look up: owner/model, a Hugging Face link, or null when closed. */
  source: string | null; title?: string; onClose: () => void; onStarted?: () => void;
  /** The size already installed (catalog models), shown as such. */
  installedQuants?: string[];
}> = ({ source, title, onClose, onStarted, installedQuants = [] }) => {
  const b = useBuiltins();
  const [info, setInfo] = useState<HfInspect | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    setInfo(null); setErr(null); setShowAll(false);
    if (!source) return;
    let live = true;
    rpc<HfInspect>('hf_inspect', { source }).then((r) => { if (live) setInfo(r); }).catch((e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [source]);

  const get = async (q: string) => {
    if (!info) return;
    setBusy(q); setErr(null);
    try { await installCustomModel({ source: `${info.repo}:${q}`, kind: 'chat', title: title ? `${title} (${q})` : undefined }); onStarted?.(); onClose(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };

  // The usual sizes first; the rare ones (Q2, IQ1, F32, the "UD" variants…) behind "Show every size".
  const usual = (q: string) => /^(Q3_K_M|Q4_K_M|Q4_0|Q5_K_M|Q6_K|Q8_0|F16|BF16|IQ4_XS|MXFP4)$/.test(q);
  const rows = info ? info.quants.filter((q) => showAll || usual(q.quant) || q.quant === info.suggested) : [];
  const hidden = info ? info.quants.length - rows.length : 0;

  return (
    <Modal open={!!source} onClose={onClose} title={`Choose a size${title ? `: ${title}` : info ? `: ${info.repo.split('/').pop()}` : ''}`} wide
      footer={<Btn variant="ghost" onClick={onClose}>Close</Btn>}>
      <p className="text-[12px] text-[var(--color-text-muted)] leading-snug mb-3">
        The same model comes in several sizes. Smaller ones load on smaller computers and answer a little less well; bigger ones are closer to the original.
        {b.machine && <> Checked against this PC: {b.machine.gpu === 'none' ? `no graphics card, ${Math.round(b.machine.ramGb)} GB memory` : `${b.machine.gpuName}, ${b.machine.vramGb} GB ${b.machine.unified ? 'shared memory' : 'video memory'}`}.</>}
      </p>
      {err && <Banner tone="error" className="mb-3">{err}</Banner>}
      {!info && !err && <div className="flex items-center gap-2 text-[13px] text-[var(--color-text-muted)] py-6 justify-center"><Spinner />Looking up the sizes on Hugging Face…</div>}
      {info?.noGguf && <Banner tone="warn">{info.repo} has no GGUF files, the kind Lotus's engine runs.{info.safetensors ? ' It only has the original .safetensors files. Search for the model name with “GGUF” to find a version made for local apps.' : ''}</Banner>}
      {info && !info.noGguf && (<>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2 text-[12px] text-[var(--color-text-muted)]">
          <span className="font-mono text-[var(--color-text-main)]">{info.repo}</span>
          {info.licence && <span>Licence: {info.licence}</span>}
          {info.vision && <span className="inline-flex items-center gap-1"><Eye className="w-3.5 h-3.5" />Can see images (adds {fmtSize(info.mmprojBytes)})</span>}
        </div>
        <div role="table" aria-label="Sizes" className="rounded-[10px] border border-[var(--sep)] divide-y divide-[var(--sep)]">
          <div role="row" className="grid grid-cols-[100px_80px_1fr_110px_110px] gap-2 px-3 py-1.5 text-[12px] font-medium text-[var(--color-text-muted)]">
            <span role="columnheader">Size</span><span role="columnheader">Download</span><span role="columnheader">Quality</span><span role="columnheader">Memory needed</span><span role="columnheader" className="sr-only">Get</span>
          </div>
          {rows.map((q) => {
            const need = quantNeedGb(q.bytes, info.mmprojBytes);
            const fit = sizeFit(need, b.machine);
            const have = installedQuants.includes(q.quant);
            const suggested = q.quant === info.suggested;
            return (
              <div role="row" key={q.quant} className={cx('grid grid-cols-[100px_80px_1fr_110px_110px] gap-2 px-3 py-2 items-center text-[13px]', suggested && 'bg-[var(--color-accent-pastel)]')}>
                <span role="cell" className="font-mono font-medium">{q.quant}</span>
                <span role="cell" className="tabular-nums">{fmtSize(q.bytes + info.mmprojBytes)}</span>
                <span role="cell" className="min-w-0"><span className="block truncate">{quantQuality(q.quant).label}</span>{suggested && <span className="block text-[12px] font-medium text-[var(--color-accent-vibrant)]">Suggested for this PC</span>}</span>
                <span role="cell" className="tabular-nums"><span className="block">{need} GB</span>{fit && <span className={cx('block text-[12px] font-medium', FIT_TONE[fit])}>{SIZE_FIT_LABEL[fit]}</span>}</span>
                <span role="cell" className="flex justify-end">
                  {have ? <span className="inline-flex items-center gap-1 text-[12px] text-[var(--c-green)] font-medium"><Check className="w-3.5 h-3.5" />Installed</span>
                    : <Btn size="sm" variant={suggested ? 'primary' : 'secondary'} loading={busy === q.quant} disabled={!!busy || !b.available} icon={<Download className="w-3 h-3" />} onClick={() => void get(q.quant)}>Get</Btn>}
                </span>
              </div>
            );
          })}
        </div>
        {hidden > 0 && <button type="button" className="mt-2 text-[12px] font-medium text-[var(--color-accent-vibrant)] hover:underline" onClick={() => setShowAll(true)}>Show every size ({hidden} more)</button>}
        <p className="mt-3 text-[12px] text-[var(--color-text-muted)] leading-snug">Memory needed counts the model and an 8K-token conversation. Fits well: it runs on the graphics card. Will be slow: part of it runs on the processor. Won't fit: this PC doesn't have the memory.</p>
        {!b.available && <p className="mt-2 text-[12px] text-[var(--c-orange)]">Downloading needs the Lotus core, which isn't running.</p>}
      </>)}
    </Modal>
  );
};
