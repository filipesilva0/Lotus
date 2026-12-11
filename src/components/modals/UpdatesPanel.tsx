import React from 'react';
import { Download, RefreshCw, CheckCircle2, Undo2 } from 'lucide-react';
import { Banner, Btn, Card } from '../common/ui';
import { Toggle } from '../common/Toggle';
import type { Updates } from '../../hooks/useUpdates';
import { Changelog } from '../common/Changelog';
import { openExternal } from '../../lib/open';

const mb = (n: number) => (n / 1048576).toFixed(1);

export const UpdatesPanel: React.FC<{ u: Updates }> = ({ u }) => {
  const { state } = u;
  const busy = state.kind === 'checking' || state.kind === 'installing';

  if (!u.supported) {
    return <div className="space-y-4"><Banner tone="info">Updates are available in the Lotus desktop app. This is the browser preview.</Banner><Changelog version={null} /></div>;
  }

  if (u.store) {
    return (
      <div className="space-y-4">
        <Card className="p-4">
          <p className="text-sm font-semibold text-[var(--color-text-main)]">Lotus {u.version ?? ''}</p>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-relaxed">
            This copy came from the Microsoft Store, which installs new versions for you. To update now, open the
            Store, go to Library and press Get updates.
          </p>
        </Card>
        <Changelog version={u.version} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[var(--color-text-main)]">Lotus {u.version ?? ''}</p>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5">
            {state.kind === 'current' && `You're on the latest version. Checked ${new Date(state.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`}
            {state.kind === 'checking' && 'Checking for updates…'}
            {state.kind === 'available' && `Version ${state.info.version} is available.`}
            {state.kind === 'installing' && (state.target ? `Downloading Lotus ${state.target}…` : 'Downloading the update…')}
            {(state.kind === 'idle' || state.kind === 'error') && 'Not checked yet this session.'}
          </p>
        </div>
        <Btn
          variant={state.kind === 'available' ? 'secondary' : 'primary'}
          loading={state.kind === 'checking'}
          disabled={busy}
          onClick={u.check}
          icon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Check for Updates
        </Btn>
      </Card>

      {state.kind === 'error' && (
        <Banner tone="error" action={<Btn size="sm" variant="ghost" onClick={u.check}>Try Again</Btn>}>
          {state.message}
        </Banner>
      )}

      {state.kind === 'available' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-[var(--color-text-main)]">
                Update to {state.info.version}
              </p>
              <p className="text-xs text-[var(--color-text-muted)]">
                You have {state.info.current}.{state.info.date ? ` Released ${state.info.date.slice(0, 10)}.` : ''}
              </p>
            </div>
            {!u.portable && (
              <Btn variant="primary" onClick={u.install} icon={<Download className="w-3.5 h-3.5" />}>
                Download and restart
              </Btn>
            )}
          </div>
          {state.info.notes && (
            <pre className="text-xs leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto rounded-[10px] p-3 bg-[var(--hover)] text-[var(--color-text-main)] font-sans">
              {state.info.notes}
            </pre>
          )}
          {u.portable ? (
            <Banner tone="warn">
              This is a portable copy, and the installer would add a second copy instead of replacing it. Download the new
              portable zip from the release page and replace this folder; your data in <code>data\</code> is kept.
            </Banner>
          ) : (
            <p className="text-xs text-[var(--color-text-muted)]">
              Lotus closes, installs the update and reopens. Anything running (a research run, a download) stops, so finish
              it first. The installer checks the update's signature before installing.
            </p>
          )}
        </Card>
      )}

      {state.kind === 'installing' && (
        <Card className="p-4 space-y-2" aria-live="polite">
          <div className="h-1.5 rounded-[6px] bg-black/10 dark:bg-white/10 overflow-hidden">
            <div
              className="h-full bg-[var(--color-accent-vibrant)] transition-all"
              style={{ width: state.total ? `${Math.min(100, (state.downloaded / state.total) * 100)}%` : '35%' }}
            />
          </div>
          <p className="text-xs text-[var(--color-text-muted)] tabular-nums">
            {mb(state.downloaded)}{state.total ? ` of ${mb(state.total)}` : ''} MB. Lotus will restart when this finishes.
          </p>
        </Card>
      )}

      {state.kind === 'current' && (
        <p className="flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]">
          <CheckCircle2 className="w-3.5 h-3.5 text-[var(--c-green)]" /> Nothing to install.
        </p>
      )}

      <Card className="p-4 flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-[var(--color-text-main)]">Check when Lotus starts</p>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5 max-w-sm leading-relaxed">
            {u.autoCheck ? 'On: Lotus checks each time it starts.' : 'Off: Lotus checks only when you press Check for Updates.'} Checking contacts GitHub, which sees your IP address and the request, nothing else.
            Lotus never installs anything without you pressing the button.
          </p>
        </div>
        <Toggle checked={u.autoCheck} onChange={u.setAutoCheck} ariaLabel="Check for updates when Lotus starts" />
      </Card>

      <GoBack u={u} />

      <Changelog version={u.version} />
    </div>
  );
};

const RELEASES = 'https://github.com/filipesilva0/Lotus/releases';

/** Go back to the previous version (user, 2026-12-10). Not shown for the Store copy (see above). */
const GoBack: React.FC<{ u: Updates }> = ({ u }) => {
  const { rollback: r, state } = u;
  if (state.kind === 'installing') return null;
  const busy = state.kind === 'checking' || r.kind === 'looking';

  if (u.portable) {
    return (
      <Card className="p-4">
        <p className="text-sm font-semibold text-[var(--color-text-main)]">Go back to the previous version</p>
        <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-relaxed">
          This is a portable copy. To go back, download the previous version's portable zip from the{' '}
          <button type="button" className="underline" onClick={() => void openExternal(RELEASES)}>Lotus releases page</button>{' '}
          and replace this folder. Your data in <code>data\</code> is kept.
        </p>
      </Card>
    );
  }

  if (r.kind === 'found') {
    const v = r.info.version;
    return (
      <Card className="p-4 space-y-3" aria-live="polite">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-[var(--color-text-main)]">Go back to Lotus {v}?</p>
            <p className="text-xs text-[var(--color-text-muted)] mt-0.5 leading-relaxed max-w-md">
              {r.info.date ? `Released ${r.info.date.slice(0, 10)}. ` : ''}Lotus closes, installs {v} and reopens. Your chats,
              memories, models and settings stay. Anything new in {u.version ?? 'this version'} won't be there until you update
              again with Check for Updates. Like an update, the download's signature is checked before it is installed.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Btn variant="primary" onClick={() => void u.goBack(v)} icon={<Undo2 className="w-3.5 h-3.5" />}>Go back to {v}</Btn>
          <Btn variant="ghost" onClick={u.cancelRollback}>Cancel</Btn>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[var(--color-text-main)]">Go back to the previous version</p>
          <p className="text-xs text-[var(--color-text-muted)] mt-0.5 max-w-sm leading-relaxed">
            {r.kind === 'none'
              ? "There's no earlier version to go back to."
              : "If something in this version isn't working for you, Lotus can reinstall the one before it. Your chats and settings stay."}
          </p>
        </div>
        <Btn variant="secondary" loading={r.kind === 'looking'} disabled={busy} onClick={u.findPrevious} icon={<Undo2 className="w-3.5 h-3.5" />}>
          Go Back
        </Btn>
      </div>
      {r.kind === 'error' && (
        <Banner tone="error" action={<Btn size="sm" variant="ghost" onClick={u.findPrevious}>Try Again</Btn>}>{r.message}</Banner>
      )}
    </Card>
  );
};
