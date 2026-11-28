// Settings › Privacy (0.17.0): privacy mode (0.27: no internet at all), crash reports (off by default) with a preview, Copy Diagnostics, and
// the terms of use, privacy policy and open-source notices. The terms and policy are the files in
// docs/legal, so the app and the repository always say the same thing.
import React, { useState } from 'react';
import { Check, ClipboardCopy, Eye, ShieldCheck } from 'lucide-react';
import { Toggle } from '../common/Toggle';
import { Btn } from '../common/ui';
import { THIRD_PARTY_LICENSES_TEXT } from '../../data/licenses';
import { collectDiagnostics, copyDiagnostics, setCrashReports, useCrashReports, clearErrors, recentErrors } from '../../lib/diagnostics';
import type { LotusSettings } from '../../types/lotus';
import TERMS from '../../../docs/legal/TERMS.md?raw';
import PRIVACY from '../../../docs/legal/PRIVACY.md?raw';

const Doc: React.FC<{ title: string; text: string }> = ({ title, text }) => (
  <details className="group">
    <summary className="text-[13px] py-2 cursor-default select-none">{title}</summary>
    <pre className="p-4 bg-[var(--hover)] rounded-[10px] text-[12px] text-[var(--color-text-main)] whitespace-pre-wrap max-h-[360px] overflow-y-auto leading-relaxed select-text">{text}</pre>
  </details>
);

/** What privacy mode turns off, in the words the panel shows. */
export const PRIVACY_BLOCKS = ['Web search and reading web pages', 'Cloud models (OpenAI, OpenRouter and other services with your key)', 'Downloading models, engines and voices', 'Update checks', 'Crash reports', 'The browser tool and tool servers you added', 'Lotus Pro licence checks (Pro keeps working offline)'];

export const PrivacyPanel: React.FC<{ settings: LotusSettings; onUpdateSettings?: (p: Partial<LotusSettings>) => void }> = ({ settings, onUpdateSettings }) => {
  const privacy = settings.privacyMode === true;
  const crash = useCrashReports();
  const [preview, setPreview] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => { setCopied(await copyDiagnostics(settings)); setTimeout(() => setCopied(null), 2000); };
  const show = async () => setPreview(preview ? null : await collectDiagnostics(settings));
  const errs = recentErrors().length;

  return (
    <div className="space-y-4 pt-2">
      <section aria-label="Privacy mode" className={`rounded-[12px] p-3.5 space-y-2 ${privacy ? 'bg-[color-mix(in_srgb,var(--c-green)_10%,transparent)] shadow-[0_0_0_0.5px_color-mix(in_srgb,var(--c-green)_40%,transparent)]' : 'bg-[var(--hover)]'}`}>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0 flex items-start gap-2.5">
            <ShieldCheck className={`w-5 h-5 mt-px shrink-0 ${privacy ? 'text-[var(--c-green)]' : 'text-[var(--color-text-muted)]'}`} aria-hidden="true" />
            <div>
              <span className="text-[13px] font-semibold block">Privacy mode: no internet</span>
              <span className="block text-[12px] text-[var(--color-text-muted)] leading-snug mt-0.5">
                {privacy ? 'On. Nothing leaves this computer. The title bar shows “Offline” while it is on.' : 'One switch that cuts Lotus off from the internet. Everything that runs on this PC keeps working: chat, images, voice, memory, files and tasks.'}
              </span>
            </div>
          </div>
          <Toggle checked={privacy} onChange={(v) => onUpdateSettings?.({ privacyMode: v })} ariaLabel="Privacy mode: no internet" />
        </div>
        <div className="pl-[30px]">
          <p className="text-[12px] text-[var(--color-text-muted)] mb-1">{privacy ? 'Turned off now:' : 'When it is on, Lotus turns off:'}</p>
          <ul className="text-[12px] grid sm:grid-cols-2 gap-x-4 gap-y-0.5 list-disc pl-4">
            {PRIVACY_BLOCKS.map((b) => <li key={b}>{b}</li>)}
          </ul>
          <p className="text-[12px] text-[var(--color-text-muted)] mt-1.5 leading-snug">Engines on this computer or your home network (Ollama on another PC, a NAS) still work. Links you open yourself go to your own browser.</p>
        </div>
      </section>

      <section aria-label="Crash reports" className="space-y-2">
        <div className="flex items-center justify-between gap-4 py-1">
          <div className="min-w-0">
            <span className="text-[13px] block">Offer to send crash reports</span>
            <span className="block text-[12px] text-[var(--color-text-muted)] leading-snug mt-0.5">
              {crash.on ? 'On.' : 'Off.'} When Lotus breaks, it shows you the report first. Send opens a GitHub issue in your browser that you read and submit yourself. Nothing is sent without you.
            </span>
          </div>
          <Toggle checked={crash.on} onChange={setCrashReports} ariaLabel="Offer to send crash reports" />
        </div>
        <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">
          A report holds the Lotus version, your system, graphics card and memory, which engines and models are installed, and recent error messages. Never your chats, prompts, files or file names. Your user name is cut out of folder paths.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Btn size="sm" icon={<Eye className="w-3.5 h-3.5" />} onClick={() => void show()}>{preview ? 'Hide Preview' : 'Preview What’s Sent'}</Btn>
          <Btn size="sm" icon={copied ? <Check className="w-3.5 h-3.5" /> : <ClipboardCopy className="w-3.5 h-3.5" />} onClick={() => void copy()}>{copied === true ? 'Copied' : copied === false ? 'Couldn’t Copy' : 'Copy Diagnostics'}</Btn>
          {errs > 0 && <Btn size="sm" variant="ghost" onClick={() => { clearErrors(); setPreview(null); }}>Clear {errs} Saved Error{errs === 1 ? '' : 's'}</Btn>}
        </div>
        {preview && <pre aria-label="Diagnostics preview" className="p-3 bg-[var(--hover)] rounded-[10px] text-[12px] font-mono whitespace-pre-wrap max-h-[260px] overflow-y-auto select-text">{preview}</pre>}
      </section>

      <section aria-label="Terms and policies" className="border-t border-[var(--sep)] pt-2">
        <Doc title="Terms of Use" text={TERMS} />
        <Doc title="Privacy Policy" text={PRIVACY} />
        <Doc title="Open-Source Notices" text={THIRD_PARTY_LICENSES_TEXT} />
      </section>
    </div>
  );
};
