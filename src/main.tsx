import { createRoot } from 'react-dom/client';
import './fonts';
import './index.css';
import React from 'react';
import { initStore } from './lib/store';
import { installTipDismiss } from './lib/tipDismiss';
import { LotusBloom, bloomDuration, prefersReducedMotion } from './components/common/LotusBloom';
import { introSeen, markIntroSeen } from './lib/intro';

if (typeof document !== 'undefined') installTipDismiss();

/** If the window itself breaks, say so plainly and offer the diagnostics, instead of a blank page (0.17.0). */
class CrashScreen extends React.Component<{ children: React.ReactNode }, { failed: boolean; copied: boolean }> {
  state = { failed: false, copied: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { void import('./lib/diagnostics').then((d) => d.recordError('window', error, true)).catch(() => undefined); }
  render() {
    if (!this.state.failed) return this.props.children;
    const copy = () => void import('./lib/diagnostics').then((d) => d.copyDiagnostics()).then((ok) => this.setState({ copied: ok }));
    return (
      <div className="h-screen w-screen flex items-center justify-center p-6 text-[14px] text-[var(--color-text-main)]">
        <div className="max-w-[420px] space-y-3 text-center">
          <p className="text-[16px] font-semibold">Something went wrong in this window</p>
          <p className="text-[13px] text-[var(--color-text-muted)]">Your chats and files are safe. Reload to carry on. If it keeps happening, copy the diagnostics and paste them when you ask for help.</p>
          <div className="flex justify-center gap-2">
            <button type="button" className="h-8 px-3 rounded-[8px] bg-[var(--hover)]" onClick={copy}>{this.state.copied ? 'Copied' : 'Copy Diagnostics'}</button>
            <button type="button" className="h-8 px-3 rounded-[8px] bg-[var(--color-accent-fill)] text-white" onClick={() => location.reload()}>Reload</button>
          </div>
        </div>
      </div>
    );
  }
}

// Load Lotus's saved data from the core (lotus.db) before any module reads it, then start the app.
// App is imported only after that, because some modules read their saved state when they load.
//
// 0.45: the start-up screen is the frosted window with the Lotus flower in the middle, no text.
// The very first launch shows the window at once and the flower unfolds petal by petal; the app
// waits for it to finish. Later launches stay hidden while loading as before, and only if loading
// is slow does the finished flower fade in and breathe until Lotus is ready (no waiting added).
const root = createRoot(document.getElementById('root')!);
const firstLaunch = !introSeen();
const reduced = prefersReducedMotion();
let shownAt = 0;

const Startup: React.FC<{ bloom: boolean; leaving?: boolean }> = ({ bloom, leaving }) => {
  React.useEffect(() => {
    // Show the window now (it starts hidden to avoid a white flash), so the flower is seen.
    // The glass follows the system's light or dark look until the app applies the saved setting.
    void import('./lib/glass').then((g) => g.applyWindowGlass('auto', g.systemPrefersDark())).catch(() => undefined);
    const raf = requestAnimationFrame(() => void import('./lib/bus').then((b) => b.invokeNative('main_ready')).catch(() => undefined));
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="h-screen w-screen flex items-center justify-center" data-tauri-drag-region>
      <LotusBloom bloom={bloom} leaving={leaving} />
    </div>
  );
};

const showStartup = () => { shownAt = performance.now(); root.render(<Startup bloom={firstLaunch} />); };
if (firstLaunch) showStartup();
const slow = firstLaunch ? null : setTimeout(showStartup, 700);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

void initStore().finally(async () => {
  if (slow) clearTimeout(slow);
  // First launch: let the last petal open (and rest a moment) before the app loads its code,
  // so the bloom never stutters while that code is read.
  if (firstLaunch) await wait(bloomDuration(reduced) + 260 - (performance.now() - shownAt));
  const { default: App } = await import('./App.tsx');
  if (shownAt) {
    root.render(<Startup bloom={firstLaunch} leaving />);
    await wait(reduced ? 120 : 260);
  }
  if (firstLaunch) markIntroSeen();
  void import('./lib/diagnostics').then((d) => d.installCrashCatcher()).catch(() => undefined);
  void import('./lib/safety').then((s) => s.reloadAfterRestore()).catch(() => undefined); // 0.27
  root.render(<CrashScreen><App /></CrashScreen>);
});
