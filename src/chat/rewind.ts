// 0.25: go back to any point of a chat, and branch a chat into a new one.
//
// "Go back to here" never deletes anything. The chat just shows the messages up to that point
// (`rewindAt`); the next message you send starts a new version there, and the part you went back
// from stays as the other version behind the < 1 / 2 > arrows (chat/branching.ts).

import type { ChatMessage, ChatSession } from '../types/lotus';
import { addBranch } from './branching';

/** What the chat shows: everything, or the messages before the point you went back to. */
export function visibleMessages(s: Pick<ChatSession, 'messages' | 'rewindAt'>): ChatMessage[] {
  const at = s.rewindAt;
  return at === undefined || at < 0 || at >= s.messages.length ? s.messages : s.messages.slice(0, at);
}

/** Index to rewind to so that message `msgId` is the last one shown. null when it is already last. */
export function rewindIndex(messages: ChatMessage[], msgId: string): number | null {
  const i = messages.findIndex((m) => m.id === msgId);
  if (i < 0 || i === messages.length - 1) return null;
  return i + 1;
}

/** Sending after going back: the new messages become another version at the rewind point. */
export function appendAfterRewind(messages: ChatMessage[], rewindAt: number | undefined, tail: ChatMessage[]): ChatMessage[] {
  if (rewindAt === undefined || rewindAt < 0 || rewindAt >= messages.length) return [...messages, ...tail];
  return addBranch(messages, rewindAt, tail);
}

/** Only the live path, without the stored alternatives (a branched chat starts clean). */
const live = (ms: ChatMessage[]): ChatMessage[] => ms.map(({ branch: _b, isStreaming: _s, ...m }) => ({ ...m }));

/** The start of a new chat branched from `s` at message `msgId` (that message included). */
export function branchFrom(s: ChatSession, msgId: string): Partial<ChatSession> | null {
  const i = s.messages.findIndex((m) => m.id === msgId);
  if (i < 0) return null;
  const stamp = Date.now();
  const messages = live(s.messages.slice(0, i + 1)).map((m, k) => ({ ...m, id: `${m.role}-${stamp}-${k}` }));
  const title = `${s.title.replace(/ \(branch( \d+)?\)$/, '')} (branch)`.slice(0, 60);
  return {
    title, autoTitle: title, messages, branchOf: { id: s.id, msgId, title: s.title },
    folderId: s.folderId, folder: s.folder, folderOff: s.folderOff, context: s.context,
    thinkLevel: s.thinkLevel, thinking: s.thinking, webSearch: s.webSearch, personalityId: s.personalityId, replyStyle: s.replyStyle,
  };
}

export interface BranchPoint { msgId: string; index: number; versions: number; current: number; preview: string }

/** Places in this chat that have more than one version (for the small branch map). */
export function branchPoints(messages: ChatMessage[]): BranchPoint[] {
  return messages.flatMap((m, index) => (m.branch && m.branch.list.length > 1
    ? [{ msgId: m.id, index, versions: m.branch.list.length, current: m.branch.index + 1, preview: m.content.replace(/\s+/g, ' ').trim().slice(0, 60) }]
    : []));
}

/** Chats branched off this one. */
export const childBranches = (all: ChatSession[], id: string) => all.filter((x) => x.branchOf?.id === id);
