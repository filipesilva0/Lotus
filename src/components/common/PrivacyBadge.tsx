// 0.27: the title bar badge while privacy mode is on. Pressing it opens Settings → Privacy.
import React from 'react';
import { ShieldCheck } from 'lucide-react';

export const PrivacyBadge: React.FC<{ onClick: () => void; compact?: boolean }> = ({ onClick, compact }) => (
  <button type="button" onClick={onClick}
    className="tip h-6 inline-flex items-center gap-1.5 px-2.5 rounded-full text-[12px] font-medium bg-[color-mix(in_srgb,var(--c-green)_16%,transparent)] text-[var(--c-green)] hover:bg-[color-mix(in_srgb,var(--c-green)_24%,transparent)] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]"
    aria-label="Privacy mode is on: Lotus is offline. Open privacy settings"
    data-tip="Privacy mode: nothing leaves this computer. Press to change." data-tip-side="below">
    <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />{!compact && <span>Offline</span>}
  </button>
);
