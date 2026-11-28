// Settings → Backup (0.27): back up the whole setup to one file (by hand or every day or week), restore
// one (on this PC or a new one), and the file checkpoints agents leave before they change your files.

import React, { useCallback, useEffect, useState } from 'react';
import { ArchiveRestore, FolderOpen, History, RotateCcw, Save, Undo2 } from 'lucide-react';
import { Btn, Banner, Progress, Segmented, Select, SettingRow } from '../common/ui';
import { Toggle } from '../common/Toggle';
import { isTauri } from '../../lib/http';
import { kv } from '../../lib/store';
import { agentAvailable } from '../../lib/agent';
import { revealPath } from '../../lib/open';
import {
  BACKUP_KEY, backupEstimate, backupPrefs, backupSummary, baseName, createBackup, fmtBytes, fmtWhen, inspectBackup, listBackups, listCheckpoints,
  onBackupProgress, putBack, restoreBackup, type BackupFile, type BackupManifest, type BackupPrefs, type BackupProgress, type Checkpoint,
} from '../../lib/safety';

const KIND_LABEL: Record<BackupFile['kind'], string> = { manual: 'Made by you', automatic: 'Automatic', 'before-restore': 'Before a restore' };

const Heading: React.FC<{ icon: React.ReactNode; title: string; hint: React.ReactNode; action?: React.ReactNode }> = ({ icon, title, hint, action }) => (
  <div className="flex items-start justify-between gap-4 pt-1">
    <div className="flex items-start gap-2.5 min-w-0">
      <span className="mt-0.5 text-[var(--color-text-muted)]">{icon}</span>
      <div className="min-w-0">
        <h3 className="text-[13px] font-semibold">{title}</h3>
        <p className="text-[12px] text-[var(--color-text-muted)] mt-0.5 leading-snug">{hint}</p>
      </div>
    </div>
    {action && <div className="shrink-0 flex gap-2">{action}</div>}
  </div>
);

/** Who made a checkpoint, in words. */
const sourceWord = (s?: string) => (s === 'work' ? 'Work' : s === 'task' ? 'A task' : s === 'routine' ? 'A routine' : s === 'island' ? 'The island' : 'Chat');

export const BackupPanel: React.FC<{ demo?: { prefs: BackupPrefs; estimate: { bytes: number; files: number; modelsBytes: number }; backups: BackupFile[]; checkpoints: Checkpoint[] } }> = ({ demo }) => {
  const live = agentAvailable() || !!demo;
  const [prefs, setPrefs] = useState<BackupPrefs | null>(demo?.prefs ?? null);
  const [est, setEst] = useState<{ bytes: number; files: number; modelsBytes: number } | null>(demo?.estimate ?? null);
  const [backups, setBackups] = useState<BackupFile[]>(demo?.backups ?? []);
  const [cps, setCps] = useState<Checkpoint[]>(demo?.checkpoints ?? []);
  const [models, setModels] = useState(false);
  const [keys, setKeys] = useState(false);
  const [busy, setBusy] = useState<BackupProgress | null>(null);
  const [note, setNote] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<{ file: string; m: BackupManifest } | null>(null);

  const refresh = useCallback(async () => {
    if (demo || !agentAvailable()) return;
    try {
      const p = await backupPrefs();
      setPrefs(p);
      setModels((m) => m || p.models); setKeys((k) => k || p.keys);
      setBackups(await listBackups());
      setCps(await listCheckpoints(20));
    } catch (e) { setNote({ tone: 'error', text: (e as Error).message }); }
  }, [demo]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { if (!demo && agentAvailable()) backupEstimate(models).then(setEst).catch(() => setEst(null)); }, [models, demo]);
  useEffect(() => {
    if (demo) return;
    return onBackupProgress((p) => {
      if (p.finished) { setBusy(null); void refresh(); if (p.error && p.op === 'create') setNote({ tone: 'error', text: `The backup failed: ${p.error}` }); }
      else setBusy(p);
    });
  }, [demo, refresh]);

  const savePrefs = (patch: Partial<BackupPrefs>) => {
    if (!prefs) return;
    const next = { ...prefs, ...patch };
    setPrefs(next);
    const { folderUsed: _f, busy: _b, ...stored } = next; // eslint-disable-line @typescript-eslint/no-unused-vars
    kv.setItem(BACKUP_KEY, JSON.stringify(stored));
  };

  const backupNow = async (pick: boolean) => {
    setNote(null);
    let file: string | undefined;
    if (pick) {
      if (!isTauri) return;
      const { save } = await import('@tauri-apps/plugin-dialog');
      const p = await save({ title: 'Save a Lotus backup', defaultPath: `Lotus backup.lotusbackup`, filters: [{ name: 'Lotus backup', extensions: ['lotusbackup'] }] });
      if (!p) return;
      file = p.toLowerCase().endsWith('.lotusbackup') ? p : `${p}.lotusbackup`;
    }
    setBusy({ op: 'create', done: 0, total: est?.bytes ?? 0 });
    try {
      const r = await createBackup({ models, keys, file });
      savePrefs({ models, keys });
      setNote({ tone: 'info', text: `Backed up ${backupSummary(r.manifest)} (${fmtBytes(r.manifest.bytes)}) to ${baseName(r.path)}.` });
    } catch (e) { setNote({ tone: 'error', text: `The backup failed: ${(e as Error).message}` }); }
    finally { setBusy(null); void refresh(); }
  };

  const pickFolder = async () => {
    if (!isTauri) return;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const p = await open({ title: 'Where should backups go?', directory: true, multiple: false });
    if (typeof p === 'string') { savePrefs({ folder: p }); setTimeout(() => void refresh(), 300); }
  };

  const askRestore = async (file?: string) => {
    setNote(null);
    let f = file;
    if (!f) {
      if (!isTauri) return;
      const { open } = await import('@tauri-apps/plugin-dialog');
      const p = await open({ title: 'Restore a Lotus backup', multiple: false, filters: [{ name: 'Lotus backup', extensions: ['lotusbackup'] }] });
      if (typeof p !== 'string') return;
      f = p;
    }
    try { setConfirm({ file: f, m: await inspectBackup(f) }); } catch (e) { setNote({ tone: 'error', text: (e as Error).message }); }
  };

  const doRestore = async () => {
    if (!confirm) return;
    const { file } = confirm;
    setConfirm(null);
    setBusy({ op: 'restore', done: 0, total: confirm.m.bytes });
    try { await restoreBackup(file); setNote({ tone: 'info', text: 'Restored. Lotus is reloading…' }); }
    catch (e) { setBusy(null); setNote({ tone: 'error', text: `Nothing was restored: ${(e as Error).message}` }); }
  };

  const doPutBack = async (c: Checkpoint, undo = false) => {
    setNote(null);
    try {
      const r = await putBack(undo && c.undoId ? c.undoId : c.id);
      const n = r.restored + r.removed;
      setNote({ tone: r.skipped.length ? 'error' : 'info', text: `${undo ? 'Undone: ' : ''}${n} file${n === 1 ? '' : 's'} put back${r.skipped.length ? `. ${r.skipped.length} couldn’t be: ${r.skipped.map((s) => `${baseName(s.path)} (${s.why})`).join(', ')}` : ''}.` });
      void refresh();
    } catch (e) { setNote({ tone: 'error', text: (e as Error).message }); }
  };

  if (!live) return <p className="text-[13px] text-[var(--color-text-muted)] pt-2">Backups run in Lotus’s background service, which isn’t running here. They work in the desktop app.</p>;
  const pct = busy?.total ? Math.min(1, (busy.done ?? 0) / busy.total) : null;
  const shown = cps.filter((c) => !c.undoes);

  return (
    <div className="space-y-5 pt-2">
      {note && <Banner tone={note.tone === 'error' ? 'error' : 'info'}>{note.text}</Banner>}

      <section aria-label="Back up" className="space-y-1">
        <Heading icon={<Save className="w-4 h-4" />} title="Back up your setup"
          hint="One file with your chats, memory, voices, pictures, Work files, tasks, settings and plugins. Keep it somewhere safe, or restore it on a new PC."
          action={<>
            {isTauri && <Btn size="sm" disabled={!!busy} onClick={() => void backupNow(true)}>Save As…</Btn>}
            <Btn size="sm" variant="primary" loading={busy?.op === 'create'} disabled={!!busy} onClick={() => void backupNow(false)}>Back Up Now</Btn>
          </>} />
        {busy && (
          <div className="pl-[26px] py-2 space-y-1" role="status">
            <Progress value={pct} label={busy.op === 'create' ? 'Backing up' : 'Restoring'} />
            <p className="text-[12px] text-[var(--color-text-muted)] truncate">{busy.op === 'create' ? 'Backing up' : 'Restoring'}{busy.total ? ` · ${fmtBytes(busy.done ?? 0)} of ${fmtBytes(busy.total)}` : ''}{busy.file ? ` · ${baseName(busy.file)}` : ''}</p>
          </div>
        )}
        <div className="pl-[26px]">
          <SettingRow title="Include models" hint={est?.modelsBytes ? `Adds ${fmtBytes(est.modelsBytes)}. Models can be downloaded again, so most people leave them out.` : 'No downloaded models yet.'}>
            <Toggle checked={models} onChange={setModels} ariaLabel="Include models" disabled={!est?.modelsBytes} />
          </SettingRow>
          <SettingRow title="Include saved keys" hint="Cloud and server keys and your sign-in. Leave this off if the file goes to a shared drive or another person.">
            <Toggle checked={keys} onChange={setKeys} ariaLabel="Include saved keys" />
          </SettingRow>
          <p className="text-[12px] text-[var(--color-text-muted)] pt-2">{est ? `About ${fmtBytes(est.bytes)} before it is packed (${est.files.toLocaleString()} files).` : 'Working out the size…'} The engines Lotus downloads are never included: it gets them again by itself.</p>
        </div>
      </section>

      <section aria-label="Automatic backups" className="space-y-1 border-t border-[var(--sep)] pt-4">
        <Heading icon={<History className="w-4 h-4" />} title="Automatic backups"
          hint={prefs?.lastError ? <span className="text-[var(--c-red)]">The last automatic backup failed: {prefs.lastError}</span> : prefs?.last ? `Last backup: ${fmtWhen(prefs.last)}.` : 'No backup yet.'} />
        {prefs && (
          <div className="pl-[26px]">
            <SettingRow title="How often" hint="Lotus makes one in the background while it is open, without models (unless you included them above).">
              <Segmented label="How often" value={prefs.auto} onChange={(v) => savePrefs({ auto: v })} options={[{ id: 'off', label: 'Off' }, { id: 'daily', label: 'Daily' }, { id: 'weekly', label: 'Weekly' }]} />
            </SettingRow>
            <SettingRow title="Keep" hint="Older automatic backups are removed. The ones you make yourself are never removed.">
              <div className="w-28"><Select aria-label="Automatic backups to keep" value={String(prefs.keep)} onChange={(e) => savePrefs({ keep: Number(e.target.value) })}>
                {[2, 3, 5, 10].map((n) => <option key={n} value={n}>The last {n}</option>)}
              </Select></div>
            </SettingRow>
            <div className="py-3 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <span className="text-[13px] font-medium">Folder</span>
                <p className="text-[12px] text-[var(--color-text-muted)] mt-0.5 truncate" title={prefs.folderUsed}>{prefs.folderUsed}</p>
                <p className="text-[12px] text-[var(--color-text-muted)] leading-snug">To be safe from a broken drive, pick a folder on another drive, a USB stick or a cloud-synced folder.</p>
              </div>
              <div className="shrink-0 flex gap-2">
                {isTauri && <Btn size="sm" icon={<FolderOpen className="w-3.5 h-3.5" />} onClick={() => void revealPath(prefs.lastPath || prefs.folderUsed).catch(() => undefined)}>Show</Btn>}
                {isTauri && <Btn size="sm" onClick={() => void pickFolder()}>Change…</Btn>}
              </div>
            </div>
          </div>
        )}
      </section>

      <section aria-label="Restore" className="space-y-2 border-t border-[var(--sep)] pt-4">
        <Heading icon={<ArchiveRestore className="w-4 h-4" />} title="Restore"
          hint="Brings back everything in a backup. Lotus first backs up how things are now, so you can go back."
          action={isTauri ? <Btn size="sm" disabled={!!busy} onClick={() => void askRestore()}>Restore From File…</Btn> : undefined} />
        {confirm && (
          <div className="ml-[26px] rounded-[10px] bg-[var(--color-bg-card)] shadow-[0_0_0_0.5px_var(--sep)] p-3 space-y-2" role="alertdialog" aria-label="Restore this backup?">
            <p className="text-[13px] font-semibold">Restore the backup from {fmtWhen(confirm.m.created)}?</p>
            <p className="text-[12px] leading-snug">It has {backupSummary(confirm.m)}{confirm.m.includes.models ? ', with models' : ''}{confirm.m.includes.keys ? ' and saved keys' : ''}. Your chats, memory and settings now are replaced by the ones in it. Files in Lotus Studio that aren’t in the backup stay.</p>
            <p className="text-[12px] text-[var(--color-text-muted)]">{baseName(confirm.file)} · made by Lotus {confirm.m.core}{confirm.m.includes.keys ? '' : '. Keys saved on this PC stay as they are'}.</p>
            <div className="flex justify-end gap-2">
              <Btn size="sm" variant="ghost" onClick={() => setConfirm(null)}>Cancel</Btn>
              <Btn size="sm" variant="primary" onClick={() => void doRestore()}>Restore</Btn>
            </div>
          </div>
        )}
        {backups.length > 0 ? (
          <ul className="ml-[26px] divide-y divide-[var(--sep)]" aria-label="Backups in the folder">
            {backups.slice(0, 8).map((b) => (
              <li key={b.path} className="py-2 flex items-center gap-3 text-[12px]">
                <div className="min-w-0 flex-1">
                  <span className="text-[13px] block">{fmtWhen(b.created)}</span>
                  <span className="text-[var(--color-text-muted)]">{KIND_LABEL[b.kind]} · {fmtBytes(b.bytes)}</span>
                </div>
                <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => void askRestore(b.path)}>Restore…</Btn>
              </li>
            ))}
          </ul>
        ) : <p className="ml-[26px] text-[12px] text-[var(--color-text-muted)]">No backups in this folder yet.</p>}
      </section>

      <section aria-label="File checkpoints" className="space-y-2 border-t border-[var(--sep)] pt-4">
        <Heading icon={<RotateCcw className="w-4 h-4" />} title="File checkpoints"
          hint="Before an agent changes or replaces one of your files, Lotus keeps a copy of how it was. Put Back returns every file that job touched; a file it created is removed. Kept for two weeks." />
        {shown.length ? (
          <ul className="ml-[26px] divide-y divide-[var(--sep)]" aria-label="Recent checkpoints">
            {shown.map((c) => {
              const files = c.files.filter((f) => !f.skipped);
              const undo = c.undoId ? cps.find((x) => x.id === c.undoId) : undefined;
              const canUndo = !!c.restored && !!undo && !undo.restored;
              return (
                <li key={c.id} className="py-2 flex items-center gap-3 text-[12px]">
                  <div className="min-w-0 flex-1">
                    <span className="text-[13px] block truncate" title={c.title}>{c.title || 'An agent job'}</span>
                    <span className="text-[var(--color-text-muted)] block truncate" title={c.files.map((f) => f.path).join('\n')}>
                      {sourceWord(c.source)} · {fmtWhen(c.created)} · {files.map((f) => baseName(f.path)).slice(0, 3).join(', ')}{files.length > 3 ? ` and ${files.length - 3} more` : ''}
                      {canUndo ? ` · put back ${fmtWhen(c.restored!)}` : ''}
                    </span>
                  </div>
                  {canUndo
                    ? <Btn size="sm" variant="ghost" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => void doPutBack(c, true)}>Undo Put Back</Btn>
                    : <Btn size="sm" icon={<RotateCcw className="w-3.5 h-3.5" />} disabled={!files.length} onClick={() => void doPutBack(c)}>Put Back</Btn>}
                </li>
              );
            })}
          </ul>
        ) : <p className="ml-[26px] text-[12px] text-[var(--color-text-muted)]">None yet. They appear when an agent changes a file.</p>}
      </section>
    </div>
  );
};
