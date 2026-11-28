// 0.27 safety net in the app: backups, restore and file checkpoints (core/src/safety.ts does the work).

import { onCoreEvent, rpc } from './core';

export interface BackupManifest {
  format: number; core: string; schema: number; created: number;
  kind: 'manual' | 'automatic' | 'before-restore';
  includes: { models: boolean; keys: boolean };
  counts: { chats: number; memories: number; tasks: number; routines: number; files: number };
  bytes: number;
}
export interface BackupFile { path: string; name: string; bytes: number; created: number; kind: BackupManifest['kind'] }
export interface BackupPrefs { auto: 'off' | 'daily' | 'weekly'; keep: number; folder: string; models: boolean; keys: boolean; last?: number; lastError?: string; lastPath?: string; folderUsed: string; busy: string | null }
export interface CheckpointFile { path: string; existed: boolean; bytes?: number; copy?: string; skipped?: string }
export interface Checkpoint { id: string; title: string; source?: string; ref?: string; created: number; restored?: number; undoId?: string; undoes?: string; files: CheckpointFile[] }
export interface BackupProgress { op: 'create' | 'restore'; done?: number; total?: number; file?: string; finished?: boolean; error?: string; path?: string }

export const BACKUP_KEY = 'lotus.backup.v1';
export const backupPrefs = () => rpc<BackupPrefs>('backup_prefs');
export const backupEstimate = (models: boolean) => rpc<{ bytes: number; files: number; modelsBytes: number }>('backup_estimate', { models });
export const createBackup = (o: { models: boolean; keys: boolean; file?: string }) => rpc<{ path: string; manifest: BackupManifest }>('backup_create', o);
export const listBackups = () => rpc<BackupFile[]>('backup_list');
export const inspectBackup = (file: string) => rpc<BackupManifest>('backup_inspect', { file });
export const restoreBackup = (file: string) => rpc<{ manifest: BackupManifest; files: number; safety: string | null }>('backup_restore', { file });
export const listCheckpoints = (limit = 30) => rpc<Checkpoint[]>('checkpoint_list', { limit });
export const getCheckpoint = (id: string) => rpc<Checkpoint | null>('checkpoint_get', { id });
export const putBack = (id: string) => rpc<{ restored: number; removed: number; skipped: { path: string; why: string }[]; undoId: string }>('checkpoint_restore', { id });

/** Backup progress events from the core. */
export const onBackupProgress = (fn: (p: BackupProgress) => void) => onCoreEvent((e) => { const x = e as unknown as { type: string } & BackupProgress; if (x.type === 'backup') fn(x); });

let watching = false;
/** After a restore every window reloads, so what it shows comes from the restored setup. */
export function reloadAfterRestore() {
  if (watching) return;
  watching = true;
  onCoreEvent((e) => { if ((e as { type: string }).type === 'restored') setTimeout(() => location.reload(), 400); });
}

export const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);

/** "Today 17:52", "Yesterday 09:10", "28 Nov 17:52". */
export function fmtWhen(t: number, now = Date.now()): string {
  const d = new Date(t), today = new Date(now);
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(today) - day(d)) / 86_400_000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Yesterday ${time}`;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) })} ${time}`;
}

/** What a backup holds, in one line ("12 chats, 48 memories, 5 tasks and 230 files"). */
export function backupSummary(m: Pick<BackupManifest, 'counts'>): string {
  const n = (v: number, one: string, many: string) => `${v.toLocaleString()} ${v === 1 ? one : many}`;
  const parts = [n(m.counts.chats, 'chat', 'chats'), n(m.counts.memories, 'memory', 'memories'), n(m.counts.tasks + m.counts.routines, 'task or routine', 'tasks and routines'), n(m.counts.files, 'file', 'files')];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
