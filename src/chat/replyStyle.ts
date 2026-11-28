// 0.25: how replies are written. A default in Settings, and each chat can pick its own.
import type { ReplyStyle } from '../types/lotus';

export const REPLY_STYLES: { id: ReplyStyle; label: string; hint: string; prompt: string }[] = [
  { id: 'normal', label: 'Normal', hint: 'Lotus decides how much to say', prompt: '' },
  { id: 'concise', label: 'Concise', hint: 'Short, direct answers', prompt: 'Reply style: concise. Answer in as few words as the question allows. Lead with the answer, skip preambles, recaps and offers of more help. Use a list only when it is shorter than prose.' },
  { id: 'explanatory', label: 'Explanatory', hint: 'Explains the why, step by step', prompt: 'Reply style: explanatory. Explain the reasoning behind the answer: why it works, what the steps are and what to watch out for. Use plain words and define any term you need.' },
  { id: 'learning', label: 'Learning', hint: 'Teaches, and lets you try first', prompt: 'Reply style: learning. Act as a patient tutor. Guide the user to the answer instead of handing it over: give a hint or ask one question at a time, check what they understood, and give the full answer when they ask for it or are stuck.' },
  { id: 'proactive', label: 'Proactive', hint: 'Suggests next steps and spots problems', prompt: 'Reply style: proactive. After answering, point out problems or risks the user did not ask about, and suggest one or two useful next steps. Keep these short and clearly separate from the answer.' },
];

export const replyStyleOf = (chat: ReplyStyle | undefined, fallback: ReplyStyle | undefined): ReplyStyle => chat ?? fallback ?? 'normal';
export const replyStyleLabel = (id: ReplyStyle) => REPLY_STYLES.find((s) => s.id === id)?.label ?? 'Normal';

/** Text added to the system prompt for this style ('' for Normal). */
export function replyStyleBlock(id: ReplyStyle): string {
  const p = REPLY_STYLES.find((s) => s.id === id)?.prompt;
  return p ? `\n\n${p}` : '';
}
