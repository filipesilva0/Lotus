/**
 * 0.24: one way to put text on the clipboard. `navigator.clipboard.writeText` is refused now and then in
 * the desktop app (the window lost focus for a moment, or WebView2 said no), and every Copy button used
 * `void writeText(...)`, so the button said "Copied" while nothing was copied. This tries the clipboard
 * API first, then the older copy command through a hidden text box, and says whether it worked.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall back below */ }
  return legacyCopy(text);
}

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement as HTMLElement | null;
  const sel = document.getSelection();
  const ranges = sel ? Array.from({ length: sel.rangeCount }, (_, i) => sel.getRangeAt(i)) : [];
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  // Put back whatever the person had selected or focused.
  if (sel) { sel.removeAllRanges(); ranges.forEach((r) => sel.addRange(r)); }
  active?.focus?.({ preventScroll: true });
  return ok;
}
