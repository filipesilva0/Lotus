import React, { useState } from 'react';
import { Plus, Search, SquarePen, Pin, PinOff, Pencil, Trash2, Folder, FolderPlus, FolderInput, X, Check, ChevronDown, ChevronRight, MoreHorizontal } from 'lucide-react';
import { offerUndo } from '../common/Alerts';
import { GenSession } from '../../hooks/useGallery';
import { ChatFolder } from '../../types/lotus';
import { Btn, IconBtn, TextInput, cx } from '../common/ui';
import { MenuItem, Popover, SidebarPane, groupByDate } from '../common/Pane';
import { uid } from '../../lib/persist';

interface Props {
  sessions: GenSession[]; activeId: string; folders: ChatFolder[]; onFolders: (f: ChatFolder[]) => void;
  onSelect: (id: string) => void; onNew: () => void; onDelete: (id: string) => void; onPatch: (id: string, fn: (s: GenSession) => GenSession) => void;
  /** The row a running generation belongs to (shows a spinner on that row). */
  busyId?: string | null;
}

export const ImageSidebar: React.FC<Props> = ({ sessions, activeId, folders, onFolders, onSelect, onNew, onDelete, onPatch, busyId }) => {
  const [q, setQ] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [open, setOpen] = useState(true);
  const needle = q.trim().toLowerCase();
  const list = sessions.filter((s) => s.versions.length > 0 || s.id === activeId || s.id === busyId)
    .filter((s) => (!folder || s.folderId === folder) && (!needle || s.title.toLowerCase().includes(needle) || s.versions.some((v) => v.prompt.toLowerCase().includes(needle) || String(v.seed) === needle)));
  const pinned = list.filter((s) => s.pinned);
  const groups = groupByDate<GenSession>(list.filter((s) => !s.pinned));

  /** Pin or unpin, with Undo: a stray click can no longer quietly move a generation. */
  const togglePin = (s: GenSession) => {
    const was = !!s.pinned;
    onPatch(s.id, (x) => ({ ...x, pinned: !was }));
    offerUndo(was ? `Unpinned “${s.title}”` : `Pinned “${s.title}”`, () => onPatch(s.id, (x) => ({ ...x, pinned: was })), () => undefined);
  };
  /** Deletes a project (its generations stay, with no project), with Undo. */
  const removeFolder = (f: ChatFolder) => {
    const before = folders;
    const moved = sessions.filter((x) => x.folderId === f.id).map((x) => x.id);
    onFolders(folders.filter((x) => x.id !== f.id));
    if (folder === f.id) setFolder(null);
    offerUndo(`Project “${f.name}” deleted`, () => { onFolders(before); moved.forEach((id) => onPatch(id, (x) => ({ ...x, folderId: f.id }))); }, () => undefined);
  };

  const commit = (id: string) => { if (draft.trim()) onPatch(id, (s) => ({ ...s, title: draft.trim() })); setRenaming(null); };

  const row = (s: GenSession) => {
    const on = s.id === activeId;
    const thumb = s.versions[s.index]?.url;
    return (
      <div key={s.id} role="button" tabIndex={0} aria-label={s.title || 'New picture'} aria-current={on ? 'true' : undefined} onClick={() => onSelect(s.id)} onKeyDown={(e) => { if (e.key === 'Enter' && renaming !== s.id) onSelect(s.id); }}
        className={cx('group relative flex items-center gap-2 p-1.5 rounded-[8px] cursor-default', on ? 'bg-[var(--pressed)] [--row-bg:var(--pressed)]' : 'hover:bg-[var(--hover)] [--row-bg:var(--hover)]')}>
        <span className="relative w-9 h-9 rounded-[6px] overflow-hidden bg-[var(--hover)] shrink-0 shadow-[0_0_0_0.5px_var(--sep)]">
          {thumb && <img src={thumb} alt="" className={cx('w-full h-full object-cover', s.id === busyId && 'opacity-50')} />}
          {s.id === busyId && <span className="absolute inset-0 flex items-center justify-center"><span className="w-4 h-4 rounded-full border-2 border-[var(--color-accent-vibrant)] border-t-transparent animate-spin" /></span>}
        </span>
        <span className="flex-1 min-w-0">
          {renaming === s.id ? (
            <input autoFocus value={draft} aria-label="Generation title" onChange={(e) => setDraft(e.target.value)} onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(s.id); if (e.key === 'Escape') setRenaming(null); }} onBlur={() => commit(s.id)}
              className="w-full h-6 px-1.5 rounded-[5px] bg-[var(--color-bg-card)] text-[13px] shadow-[0_0_0_0.5px_var(--sep)] focus:outline-none" />
          ) : (<>
            <span className={cx('block truncate text-[13px]', on ? 'font-medium' : 'text-[var(--color-text-muted)]')}>{s.title}</span>
            <span className="block text-[12px] text-[var(--color-text-muted)]">{s.id === busyId ? 'Generating…' : `${s.versions.length} image${s.versions.length === 1 ? '' : 's'}`}</span>
          </>)}
        </span>
        {renaming !== s.id && (
          // 0.19 critique #13: four buttons used to slide in over the middle of the row, so a click
          // meant to open it could land on Pin. Now only Pin and a "More" menu sit at the far right,
          // on top of the row (the title keeps its width), and pinning says so with Undo.
          <span className="absolute right-1 top-1/2 -translate-y-1/2 hidden group-hover:flex group-focus-within:flex items-center gap-0.5 pl-3 rounded-r-[8px] bg-[linear-gradient(to_right,transparent,var(--row-bg)_0.75rem)]"
            onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <IconBtn label={s.pinned ? 'Unpin' : 'Pin'} className="!w-6 !h-6" onClick={() => togglePin(s)}>{s.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}</IconBtn>
            <Popover align="right" trigger={(o, t) => <IconBtn label="More actions" aria-expanded={o} aria-haspopup="menu" className="!w-6 !h-6" onClick={t}><MoreHorizontal className="w-3.5 h-3.5" /></IconBtn>}>
              {(close) => (<>
                <MenuItem onClick={() => { setDraft(s.title); setRenaming(s.id); close(); }}><Pencil className="w-3.5 h-3.5" />Rename</MenuItem>
                <p className="px-2.5 pt-1.5 pb-0.5 text-[11px] font-semibold text-[var(--color-text-muted)]">Move to project</p>
                <MenuItem active={!s.folderId} onClick={() => { onPatch(s.id, (x) => ({ ...x, folderId: undefined })); close(); }}><FolderInput className="w-3.5 h-3.5" />No project</MenuItem>
                {folders.map((f) => <MenuItem key={f.id} active={s.folderId === f.id} onClick={() => { onPatch(s.id, (x) => ({ ...x, folderId: f.id })); close(); }}><Folder className="w-3.5 h-3.5" />{f.name}</MenuItem>)}
                <div className="my-1 h-px bg-[var(--sep)]" />
                <MenuItem danger onClick={() => { close(); onDelete(s.id); }}><Trash2 className="w-3.5 h-3.5" />Delete</MenuItem>
              </>)}
            </Popover>
          </span>
        )}
      </div>
    );
  };

  return (
    <SidebarPane label="Gallery">
      <div className="p-3 space-y-2">
        <Btn variant="primary" className="w-full" icon={<Plus className="w-3.5 h-3.5" />} onClick={onNew}>New Image</Btn>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--color-text-muted)]" aria-hidden="true" />
          <input type="search" aria-label="Search prompts, seeds and titles" placeholder="Search prompts" value={q} onChange={(e) => setQ(e.target.value)}
            className="w-full h-7 pl-8 pr-2 rounded-[6px] bg-[var(--hover)] text-[13px] placeholder:text-[var(--color-text-muted)] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]" />
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-3 space-y-3">
        <div>
          <div className="flex items-center justify-between px-1.5 mb-1">
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1 text-[12px] font-semibold text-[var(--color-text-muted)]">{open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}Projects</button>
            <IconBtn label="New project" className="!w-6 !h-6" onClick={() => { setOpen(true); setAdding(true); }}><FolderPlus className="w-3.5 h-3.5" /></IconBtn>
          </div>
          {open && (
            <div className="space-y-0.5">
              {adding && (
                <div className="flex items-center gap-1 px-1">
                  <TextInput autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name" aria-label="Project name" className="!h-7"
                    onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { onFolders([...folders, { id: uid('fld'), name: name.trim() }]); setName(''); setAdding(false); } if (e.key === 'Escape') setAdding(false); }} />
                  <IconBtn label="Cancel" onClick={() => setAdding(false)}><X className="w-3.5 h-3.5" /></IconBtn>
                </div>
              )}
              {folders.map((f) => (
                <div key={f.id} role="button" tabIndex={0} aria-pressed={folder === f.id} aria-label={`Folder ${f.name}`} onClick={() => setFolder(folder === f.id ? null : f.id)} onKeyDown={(e) => { if (e.key === 'Enter') setFolder(folder === f.id ? null : f.id); }}
                  className={cx('group flex items-center gap-2 px-2.5 h-8 rounded-[8px] text-[13px] cursor-default', folder === f.id ? 'bg-[var(--pressed)] font-medium' : 'text-[var(--color-text-muted)] hover:bg-[var(--hover)]')}>
                  <Folder className="w-3.5 h-3.5" /><span className="flex-1 truncate">{f.name}</span>
                  <IconBtn label={`Delete project ${f.name}`} className="!w-5 !h-5 hidden group-hover:inline-flex group-focus-within:inline-flex" onClick={(e) => { e.stopPropagation(); removeFolder(f); }}><X className="w-3 h-3" /></IconBtn>
                </div>
              ))}
            </div>
          )}
        </div>
        {pinned.length > 0 && <div><h3 className="px-1.5 mb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">Pinned</h3><div className="space-y-0.5">{pinned.map(row)}</div></div>}
        {groups.map((g) => <div key={g.label}><h3 className="px-1.5 mb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">{g.label}</h3><div className="space-y-0.5">{g.items.map(row)}</div></div>)}
        {!list.length && <p className="px-2.5 py-3 text-[13px] text-[var(--color-text-muted)]">{needle ? 'Nothing matches that search.' : 'Your generations will appear here.'}</p>}
      </div>
    </SidebarPane>
  );
};
