// 0.25: projects (chat folders) get colours, and several chats can be moved at once.
import type { ChatFolder, ChatSession } from '../types/lotus';

/** Colours use the app's palette variables, so they suit light and dark. */
export const FOLDER_COLOURS: { id: string; label: string; css: string }[] = [
  { id: 'grey', label: 'Grey', css: 'var(--color-text-muted)' },
  { id: 'blue', label: 'Blue', css: 'var(--c-blue)' },
  { id: 'green', label: 'Green', css: 'var(--c-green)' },
  { id: 'yellow', label: 'Yellow', css: '#C99A06' },
  { id: 'orange', label: 'Orange', css: 'var(--c-orange)' },
  { id: 'red', label: 'Red', css: 'var(--c-red)' },
  { id: 'purple', label: 'Purple', css: 'var(--c-purple)' },
  { id: 'pink', label: 'Pink', css: '#E0457B' },
];
export const folderColour = (f: ChatFolder | undefined) => FOLDER_COLOURS.find((c) => c.id === f?.color)?.css ?? FOLDER_COLOURS[0].css;

/** Moves the chats in `ids` into `folderId` (undefined = no project). */
export const moveChats = (sessions: ChatSession[], ids: string[], folderId: string | undefined): ChatSession[] =>
  sessions.map((s) => (ids.includes(s.id) ? { ...s, folderId } : s));

/**
 * Shift-click selects the range between the last clicked chat and this one, in the order shown;
 * Ctrl/Cmd-click adds or removes one chat.
 */
export function selectChats(order: string[], selected: string[], anchor: string | null, id: string, mode: 'toggle' | 'range'): string[] {
  if (mode === 'range' && anchor && order.includes(anchor) && order.includes(id)) {
    const [a, b] = [order.indexOf(anchor), order.indexOf(id)].sort((x, y) => x - y);
    return Array.from(new Set([...selected, ...order.slice(a, b + 1)]));
  }
  return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
}
