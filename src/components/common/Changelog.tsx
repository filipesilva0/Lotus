// 0.37: the changelog in the app. Under the version in Settings → Updates, and once after each update.
import React, { useEffect, useState } from 'react';
import { CHANGELOG } from '../../lib/changelogNotes';
import { compareVersions, unseen, type ChangelogEntry } from '../../lib/changelog';
import { kv } from '../../lib/store';
import { Modal } from './Modal';
import { Btn } from './ui';

const bold = (t: string, key: string): React.ReactNode[] =>
  t.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <strong key={`${key}${i}`} className="font-semibold text-[var(--color-text-main)]">{p.slice(2, -2)}</strong> : p));

/** Release notes are short Markdown: a first line, ## headings and - bullets. */
export const NotesText: React.FC<{ text: string }> = ({ text }) => {
  const out: React.ReactNode[] = [];
  let items: string[] = [];
  const flush = () => { if (items.length) { const l = items; out.push(<ul key={out.length} className="list-disc pl-5 space-y-1 my-1.5">{l.map((t, i) => <li key={i}>{bold(t, `b${out.length}-${i}`)}</li>)}</ul>); items = []; } };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const h = /^#{1,4}\s+(.*)$/.exec(line), li = /^[-*]\s+(.*)$/.exec(line);
    if (li) { items.push(li[1]); continue; }
    flush();
    if (h) out.push(<h4 key={out.length} className="text-[12.5px] font-semibold text-[var(--color-text-main)] mt-3 mb-0.5">{h[1]}</h4>);
    else if (line) out.push(<p key={out.length} className="my-1.5">{bold(line, `p${out.length}`)}</p>);
  }
  flush();
  return <div className="text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">{out}</div>;
};

/** Settings → Updates: what's new in this version, then only the version before it (user, 2026-12-10). */
export const Changelog: React.FC<{ version: string | null }> = ({ version }) => {
  const here = CHANGELOG.find((e) => e.version === version) ?? (version ? undefined : CHANGELOG[0]);
  // The one version before this one: the one "Go back" installs.
  const earlier = CHANGELOG.filter((e) => e !== here && (!version || compareVersions(e.version, version) > 0)).slice(0, 1);
  if (!CHANGELOG.length) return null;
  return (
    <section aria-label="Changelog" className="space-y-2">
      <h3 className="text-[13px] font-semibold text-[var(--color-text-main)]">What's new{here ? ` in ${here.version}` : ''}</h3>
      {here ? <NotesText text={here.text} /> : <p className="text-[12.5px] text-[var(--color-text-muted)]">There are no notes for this version.</p>}
      {earlier.length > 0 && (
        <div className="pt-1 space-y-1">
          {earlier.map((e) => (
            <details key={e.version} className="group rounded-[8px] px-2 -mx-2 open:bg-[var(--hover)]">
              <summary className="cursor-pointer py-1.5 text-[12.5px] font-medium text-[var(--color-text-main)]">Previous version: Lotus {e.version}</summary>
              <div className="pb-2"><NotesText text={e.text} /></div>
            </details>
          ))}
        </div>
      )}
    </section>
  );
};

const SEEN_KEY = 'lotus.whatsnew.lastSeen';

/** Once after an update: what changed since the version opened last time. */
export const WhatsNewAfterUpdate: React.FC<{ version: string | null; onOpenUpdates?: () => void }> = ({ version, onOpenUpdates }) => {
  const [show, setShow] = useState<ChangelogEntry[]>([]);
  useEffect(() => {
    if (!version) return;
    let last: string | null = null;
    try { last = kv.getItem(SEEN_KEY); } catch { /* storage off */ }
    setShow(unseen(CHANGELOG, version, last));
    try { kv.setItem(SEEN_KEY, version); } catch { /* storage off */ }
  }, [version]);
  if (!show.length) return null;
  const close = () => setShow([]);
  return (
    <Modal open onClose={close} wide title={`Lotus is up to date: ${version}`}
      footer={<>{onOpenUpdates && <Btn variant="ghost" onClick={() => { close(); onOpenUpdates(); }}>Updates</Btn>}<Btn variant="primary" onClick={close}>Got it</Btn></>}>
      <div className="space-y-5">
        {show.map((e) => (
          <section key={e.version}>
            <h3 className="text-[14px] font-semibold text-[var(--color-text-main)]">What's new in {e.version}</h3>
            <NotesText text={e.text} />
          </section>
        ))}
      </div>
    </Modal>
  );
};
