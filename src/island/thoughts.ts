// 0.26: where a quick thought from the island's note box goes: memory, the task board, or a notes file.

export type ThoughtTo = 'memory' | 'task' | 'notes';

export const THOUGHT_TO: { id: ThoughtTo; label: string; hint: string }[] = [
  { id: 'memory', label: 'Memory', hint: 'Lotus remembers it in every chat' },
  { id: 'task', label: 'Tasks', hint: 'A card in To do on the task board' },
  { id: 'notes', label: 'Notes file', hint: 'A line in a Markdown file in Lotus Studio/Notes' },
];

export const thoughtLabel = (t: ThoughtTo) => THOUGHT_TO.find((x) => x.id === t)?.label ?? 'Memory';

/** Typing "task: call Ana" or "note: idea" sends it there whatever the default is (the prefix goes). */
export function thoughtTarget(text: string, fallback: ThoughtTo): { to: ThoughtTo; text: string } {
  const m = /^\s*(task|todo|note|notes|remember|memory)\s*:\s*/i.exec(text);
  if (!m) return { to: fallback, text: text.trim() };
  const k = m[1].toLowerCase();
  return { to: k === 'task' || k === 'todo' ? 'task' : k.startsWith('note') ? 'notes' : 'memory', text: text.slice(m[0].length).trim() };
}

/** What Lotus says after it kept a thought. */
export const keptMessage = (to: ThoughtTo, file?: string) =>
  to === 'memory' ? 'Kept in memory. Lotus will remember it.' : to === 'task' ? 'Added to your tasks (To do).' : `Added to “${(file || 'Quick notes').replace(/\.md$/i, '')}” in Lotus Studio/Notes.`;
