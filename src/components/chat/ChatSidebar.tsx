import React, { useState } from 'react';
import { Plus, Search, SquarePen, Pin, PinOff, Pencil, Trash2, Folder, FolderPlus, FolderInput, EyeOff, Check, X, ChevronDown, ChevronRight, FlaskConical, GitBranch, Palette } from 'lucide-react';
import { FOLDER_COLOURS, folderColour, selectChats } from '../../chat/folders';
import type { Project } from '../../research/types';
import { PhaseBadge } from '../research/bits';
import { ago } from '../research/ResearchWorkspace';
import { ChatFolder, ChatSession } from '../../types/lotus';
import { Btn, IconBtn, TextInput, cx } from '../common/ui';
import { MenuItem, Popover, SidebarPane, groupByDate } from '../common/Pane';
import { uid } from '../../lib/persist';
import { offerUndo } from '../common/Alerts';

interface Props {
  sessions: ChatSession[]; activeId: string; folders: ChatFolder[];
  onFolders: (f: ChatFolder[]) => void;
  onSelect: (id: string) => void; onNew: () => void; onDelete: (id: string) => void;
  /** 0.25: delete several chats with one Undo. */
  onDeleteMany?: (ids: string[]) => void;
  onPatch: (id: string, fn: (s: ChatSession) => ChatSession) => void;
  /** Deep research tasks (session 8: Research lives inside Chat). */
  research?: { projects: Project[]; openId: string | null; onOpen: (id: string) => void; onNew: () => void; onDelete: (id: string) => void };
}

export const ChatSidebar: React.FC<Props> = ({ sessions, activeId, folders, onFolders, onSelect, onNew, onDelete, onDeleteMany, onPatch, research }) => {
  const [q, setQ] = useState('');
  const [folder, setFolder] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [foldersOpen, setFoldersOpen] = useState(true);
  const [researchOpen, setResearchOpen] = useState(true);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  // 0.25: several chats picked with Ctrl/Shift-click, and drag-and-drop onto a project.
  const [picked, setPicked] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const [colourFor, setColourFor] = useState<string | null>(null);

  const needle = q.trim().toLowerCase();
  const visible = sessions.filter((s) =>
    (!folder || s.folderId === folder) &&
    (!needle || s.title.toLowerCase().includes(needle) || s.messages.some((m) => m.content.toLowerCase().includes(needle))));
  const pinned = visible.filter((s) => s.pinned);
  const groups = groupByDate<ChatSession>(visible.filter((s) => !s.pinned));

  const order = [...pinned, ...groups.flatMap((g) => g.items)].map((s) => s.id);
  const pickedNow = picked.filter((id) => sessions.some((s) => s.id === id));
  const moveTo = (ids: string[], folderId: string | undefined) => ids.forEach((id) => onPatch(id, (x) => ({ ...x, folderId })));
  const dragIds = (e: React.DragEvent) => { try { return JSON.parse(e.dataTransfer.getData('application/x-lotus-chats')) as string[]; } catch { return []; } };
  const dropProps = (target: string | undefined, key: string) => ({
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('application/x-lotus-chats')) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDropOn(key); } },
    onDragLeave: () => setDropOn((d) => (d === key ? null : d)),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setDropOn(null); const ids = dragIds(e); if (ids.length) { moveTo(ids, target); setPicked([]); } },
  });
  const deleteMany = (ids: string[]) => { if (onDeleteMany) onDeleteMany(ids); else ids.forEach((id) => onDelete(id)); setPicked([]); };

  const commitRename = (id: string) => { if (draft.trim()) onPatch(id, (s) => ({ ...s, title: draft.trim() })); setRenaming(null); };
  const addFolder = () => {
    if (folderName.trim()) onFolders([...folders, { id: uid('fld'), name: folderName.trim() }]);
    setFolderName(''); setAddingFolder(false);
  };

  const researchList = (research?.projects ?? []).filter((x) => !needle || x.title.toLowerCase().includes(needle) || x.question.toLowerCase().includes(needle));

  const row = (s: ChatSession) => {
    const on = s.id === activeId && !research?.openId;
    return (
      // 0.39 (critique #14): screen readers said only "button" for every chat; the row has a name now.
      <div key={s.id} role="button" tabIndex={0} aria-selected={pickedNow.includes(s.id) || undefined}
        aria-label={`${s.title || 'New conversation'}${s.pinned ? ', pinned' : ''}${s.incognito ? ', incognito' : ''}`} aria-current={on ? 'true' : undefined}
        draggable={renaming !== s.id}
        onDragStart={(e) => { const ids = pickedNow.includes(s.id) ? pickedNow : [s.id]; e.dataTransfer.setData('application/x-lotus-chats', JSON.stringify(ids)); e.dataTransfer.effectAllowed = 'move'; }}
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey) { e.preventDefault(); setPicked(selectChats(order, pickedNow.length ? pickedNow : [activeId], anchor ?? activeId, s.id, e.shiftKey ? 'range' : 'toggle')); setAnchor(s.id); return; }
          setPicked([]); setAnchor(s.id); onSelect(s.id);
        }}
        // Keyboard path for the hover actions (0.20): Tab reaches them once the row has focus; F2 renames, Delete deletes.
        aria-keyshortcuts="F2 Delete"
        onKeyDown={(e) => {
          if (renaming === s.id || e.target !== e.currentTarget) return;
          if (e.key === 'Enter') onSelect(s.id);
          else if (e.key === 'F2') { e.preventDefault(); setDraft(s.title); setRenaming(s.id); }
          else if (e.key === 'Delete') { e.preventDefault(); onDelete(s.id); }
        }}
        className={cx('group relative flex items-center gap-2 px-2.5 h-9 rounded-[8px] cursor-default',
          pickedNow.includes(s.id) ? 'bg-[var(--color-accent-pastel)] text-[var(--color-text-main)] shadow-[inset_0_0_0_1px_var(--color-accent-vibrant)]' : on ? 'bg-[var(--pressed)] font-medium' : 'text-[var(--color-text-muted)] hover:bg-[var(--hover)] hover:text-[var(--color-text-main)]')}>
        {s.incognito && <EyeOff className="w-3.5 h-3.5 shrink-0" aria-label="Incognito" />}
        {s.branchOf && <GitBranch className="w-3.5 h-3.5 shrink-0 opacity-70" aria-label="Branched chat" />}
        {s.folderId && !folder && <span className="w-2 h-2 rounded-full shrink-0" style={{ background: folderColour(folders.find((f) => f.id === s.folderId)) }} aria-label={`In ${folders.find((f) => f.id === s.folderId)?.name ?? 'a project'}`} />}
        {renaming === s.id ? (
          <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commitRename(s.id); if (e.key === 'Escape') setRenaming(null); }}
            onBlur={() => commitRename(s.id)} aria-label="Conversation title"
            className="flex-1 min-w-0 h-6 px-1.5 rounded-[5px] bg-[var(--color-bg-card)] text-[13px] text-[var(--color-text-main)] shadow-[0_0_0_0.5px_var(--sep)] focus:outline-none" />
        ) : (
          <span className="flex-1 min-w-0 truncate text-[13px]">{s.title}</span>
        )}
        {renaming !== s.id && (
          <span className="hidden group-hover:flex group-focus-within:flex items-center shrink-0" onClick={(e) => e.stopPropagation()}>
            <IconBtn label={s.pinned ? 'Unpin' : 'Pin'} className="!w-6 !h-6" onClick={() => onPatch(s.id, (x) => ({ ...x, pinned: !x.pinned }))}>{s.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}</IconBtn>
            <IconBtn label="Rename" className="!w-6 !h-6" onClick={() => { setDraft(s.title); setRenaming(s.id); }}><Pencil className="w-3.5 h-3.5" /></IconBtn>
            <Popover align="right" trigger={(_o, t) => <IconBtn label="Move to project (or drag it onto one)" className="!w-6 !h-6" onClick={t}><FolderInput className="w-3.5 h-3.5" /></IconBtn>}>
              {(close) => (<>
                <MenuItem active={!s.folderId} onClick={() => { onPatch(s.id, (x) => ({ ...x, folderId: undefined })); close(); }}>No project</MenuItem>
                {folders.map((f) => <MenuItem key={f.id} active={s.folderId === f.id} onClick={() => { onPatch(s.id, (x) => ({ ...x, folderId: f.id })); close(); }}>{f.name}</MenuItem>)}
                {!folders.length && <p className="px-2.5 py-1.5 text-[12px] text-[var(--color-text-muted)]">Create a project first.</p>}
              </>)}
            </Popover>
            <IconBtn label="Delete conversation" className="!w-6 !h-6 hover:!text-[var(--c-red)]" onClick={() => onDelete(s.id)}><Trash2 className="w-3.5 h-3.5" /></IconBtn>
          </span>
        )}
        {s.pinned && renaming !== s.id && <Pin className="w-3 h-3 shrink-0 group-hover:hidden opacity-60" aria-hidden="true" />}
      </div>
    );
  };

  return (
    <SidebarPane label="Conversations">
      <div className="p-3 space-y-2">
        <Btn variant="primary" className="w-full" icon={<Plus className="w-3.5 h-3.5" />} onClick={onNew}>New Chat</Btn>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--color-text-muted)]" aria-hidden="true" />
          <input type="search" aria-label="Search conversations" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)}
            className="w-full h-7 pl-8 pr-2 rounded-[6px] bg-[var(--hover)] text-[13px] placeholder:text-[var(--color-text-muted)] focus:outline-none focus-visible:outline-[3px] focus-visible:outline-[var(--ring)]" />
        </div>
      </div>

      {pickedNow.length > 1 && (
        <div role="toolbar" aria-label="Selected chats" className="mx-3 mb-2 flex items-center gap-1 px-2 h-9 rounded-[8px] bg-[var(--color-accent-pastel)] text-[12px]">
          <span className="font-medium mr-auto">{pickedNow.length} chats selected</span>
          <Popover align="right" trigger={(_o, t) => <IconBtn label="Move selected chats to a project" className="!w-7 !h-7" onClick={t}><FolderInput className="w-3.5 h-3.5" /></IconBtn>}>
            {(close) => (<>
              <MenuItem onClick={() => { moveTo(pickedNow, undefined); setPicked([]); close(); }}>No project</MenuItem>
              {folders.map((f) => <MenuItem key={f.id} onClick={() => { moveTo(pickedNow, f.id); setPicked([]); close(); }}><span className="w-2 h-2 rounded-full" style={{ background: folderColour(f) }} />{f.name}</MenuItem>)}
              {!folders.length && <p className="px-2.5 py-1.5 text-[12px] text-[var(--color-text-muted)]">Create a project first.</p>}
            </>)}
          </Popover>
          <IconBtn label="Pin selected chats" className="!w-7 !h-7" onClick={() => { const all = pickedNow.every((id) => sessions.find((x) => x.id === id)?.pinned); pickedNow.forEach((id) => onPatch(id, (x) => ({ ...x, pinned: !all }))); setPicked([]); }}><Pin className="w-3.5 h-3.5" /></IconBtn>
          <IconBtn label="Delete selected chats" className="!w-7 !h-7 hover:!text-[var(--c-red)]" onClick={() => deleteMany(pickedNow)}><Trash2 className="w-3.5 h-3.5" /></IconBtn>
          <IconBtn label="Clear selection" className="!w-7 !h-7" onClick={() => setPicked([])}><X className="w-3.5 h-3.5" /></IconBtn>
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-3 space-y-3">
        <div>
          <div {...dropProps(undefined, '__none')} className={cx('flex items-center justify-between px-1.5 mb-1 rounded-[6px]', dropOn === '__none' && 'bg-[var(--color-accent-pastel)]')} title="Drop chats here to take them out of their project">
            <button type="button" onClick={() => setFoldersOpen((o) => !o)} className="flex items-center gap-1 text-[12px] font-semibold text-[var(--color-text-muted)]" aria-expanded={foldersOpen}>
              {foldersOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}Projects
            </button>
            <IconBtn label="New project" className="!w-6 !h-6" onClick={() => { setFoldersOpen(true); setAddingFolder(true); }}><FolderPlus className="w-3.5 h-3.5" /></IconBtn>
          </div>
          {foldersOpen && (
            <div className="space-y-0.5">
              {addingFolder && (
                <div className="flex items-center gap-1 px-1">
                  <TextInput autoFocus value={folderName} onChange={(e) => setFolderName(e.target.value)} placeholder="Project name" aria-label="Project name"
                    onKeyDown={(e) => { if (e.key === 'Enter') addFolder(); if (e.key === 'Escape') setAddingFolder(false); }} className="!h-7" />
                  <IconBtn label="Create" onClick={addFolder}><Check className="w-3.5 h-3.5" /></IconBtn>
                  <IconBtn label="Cancel" onClick={() => setAddingFolder(false)}><X className="w-3.5 h-3.5" /></IconBtn>
                </div>
              )}
              {folders.map((f) => (<React.Fragment key={f.id}>
                <div {...dropProps(f.id, f.id)} className={cx('group flex items-center gap-2 px-2.5 h-8 rounded-[8px] text-[13px] cursor-default', dropOn === f.id ? 'bg-[var(--color-accent-pastel)] shadow-[inset_0_0_0_1.5px_var(--color-accent-vibrant)]' : folder === f.id ? 'bg-[var(--pressed)] font-medium' : 'text-[var(--color-text-muted)] hover:bg-[var(--hover)]')}
                  onClick={() => setFolder(folder === f.id ? null : f.id)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setFolder(folder === f.id ? null : f.id); }} aria-pressed={folder === f.id} aria-label={`Project ${f.name}`}>
                  <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: folderColour(f), fill: f.color ? folderColour(f) : 'none', fillOpacity: 0.25 }} />
                  <span className="flex-1 truncate">{f.name}</span>
                  <span className="text-[12px] tabular-nums group-hover:hidden group-focus-within:hidden">{sessions.filter((s) => s.folderId === f.id).length}</span>
                  <span className="hidden group-hover:flex group-focus-within:flex items-center">
                  <IconBtn label={`Colour of ${f.name}`} className="!w-5 !h-5" onClick={(e) => { e.stopPropagation(); setColourFor(colourFor === f.id ? null : f.id); }}><Palette className="w-3 h-3" /></IconBtn>
                  <IconBtn label={`Delete project ${f.name}`} className="!w-5 !h-5" onClick={(e) => {
                    e.stopPropagation();
                    const before = folders;
                    const moved = sessions.filter((s) => s.folderId === f.id).map((s) => s.id);
                    onFolders(folders.filter((x) => x.id !== f.id));
                    moved.forEach((id) => onPatch(id, (x) => ({ ...x, folderId: undefined })));
                    if (folder === f.id) setFolder(null);
                    offerUndo(`Project “${f.name}” deleted`, () => { onFolders(before); moved.forEach((id) => onPatch(id, (x) => ({ ...x, folderId: f.id }))); }, () => undefined);
                  }}><X className="w-3 h-3" /></IconBtn>
                  </span>
                </div>
                {colourFor === f.id && (
                  <div role="radiogroup" aria-label={`Colour of ${f.name}`} className="flex items-center gap-1.5 px-3 py-1.5">
                    {FOLDER_COLOURS.map((c) => (
                      <button key={c.id} type="button" role="radio" aria-checked={(f.color ?? 'grey') === c.id} aria-label={c.label} title={c.label}
                        onClick={() => { onFolders(folders.map((x) => (x.id === f.id ? { ...x, color: c.id } : x))); setColourFor(null); }}
                        className={cx('w-4 h-4 rounded-full', (f.color ?? 'grey') === c.id && 'ring-2 ring-offset-1 ring-[var(--color-accent-vibrant)] ring-offset-[var(--color-bg-sidebar)]')} style={{ background: c.css }} />
                    ))}
                  </div>
                )}
              </React.Fragment>))}
              {!folders.length && !addingFolder && <p className="px-2.5 text-[12px] text-[var(--color-text-muted)]">Group related chats into projects.</p>}
              {folders.length > 0 && <p className="px-2.5 pt-1 text-[12px] text-[var(--color-text-muted)]">Drag chats onto a project. Ctrl- or Shift-click to pick several.</p>}
            </div>
          )}
        </div>

        {research && (
          <div>
            <div className="flex items-center justify-between px-1.5 mb-1">
              <button type="button" onClick={() => setResearchOpen((o) => !o)} className="flex items-center gap-1 text-[12px] font-semibold text-[var(--color-text-muted)]" aria-expanded={researchOpen}>
                {researchOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}Deep Research
              </button>
              <IconBtn label="New deep research task" className="!w-6 !h-6" onClick={() => { setResearchOpen(true); research.onNew(); }}><FlaskConical className="w-3.5 h-3.5" /></IconBtn>
            </div>
            {researchOpen && (
              <div className="space-y-0.5">
                {researchList.map((x) => {
                  const on = x.id === research.openId;
                  return (
                    <div key={x.id} onClick={() => research.onOpen(x.id)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') research.onOpen(x.id); }}
                      aria-label={`Research: ${x.question ? x.title : 'New research task'}`}
                      aria-current={on ? 'true' : undefined}
                      className={cx('group relative flex flex-col gap-1 px-2.5 py-1.5 rounded-[8px] cursor-default', on ? 'bg-[var(--pressed)]' : 'hover:bg-[var(--hover)]')}>
                      <span className={cx('text-[13px] truncate pr-6', on ? 'font-medium text-[var(--color-text-main)]' : 'text-[var(--color-text-muted)]')}>{x.question ? x.title : 'New research task'}</span>
                      <span className="flex items-center gap-2"><PhaseBadge phase={x.phase} paused={x.paused} /><span className="text-[12px] text-[var(--color-text-muted)]">{ago(x.updatedAt)}</span></span>
                      <span className="absolute top-1 right-1 hidden group-hover:flex group-focus-within:flex" onClick={(e) => e.stopPropagation()}>
                        {confirmDel === x.id
                          ? <IconBtn label="Confirm delete" className="!w-6 !h-6 !text-[var(--c-red)]" onClick={() => { research.onDelete(x.id); setConfirmDel(null); }}><Check className="w-3.5 h-3.5" /></IconBtn>
                          : <IconBtn label="Delete research task" className="!w-6 !h-6 hover:!text-[var(--c-red)]" onClick={() => setConfirmDel(x.id)} onBlur={() => setConfirmDel(null)}><Trash2 className="w-3.5 h-3.5" /></IconBtn>}
                      </span>
                    </div>
                  );
                })}
                {!researchList.length && <p className="px-2.5 text-[12px] text-[var(--color-text-muted)]">{needle ? 'No research tasks match.' : 'Turn on Research in the chat bar to investigate a question in depth.'}</p>}
              </div>
            )}
          </div>
        )}

        {pinned.length > 0 && (
          <div><h3 className="px-1.5 mb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">Pinned</h3><div className="space-y-0.5">{pinned.map(row)}</div></div>
        )}
        {groups.map((g) => (
          <div key={g.label}><h3 className="px-1.5 mb-1 text-[12px] font-semibold text-[var(--color-text-muted)]">{g.label}</h3><div className="space-y-0.5">{g.items.map(row)}</div></div>
        ))}
        {!visible.length && <p className="px-2.5 py-3 text-[13px] text-[var(--color-text-muted)]">{needle ? `No conversations match “${q.trim()}”.` : 'No conversations here yet.'}</p>}
      </div>
    </SidebarPane>
  );
};
