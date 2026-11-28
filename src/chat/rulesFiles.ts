// 0.25: a simple editor for a chat folder's rules files, and a sign when rules are in use.
/** The parts of a discovered context file this needs (context/discover.ts ContextFile; kept DOM-free for the core). */
interface ContextFile { rel: string; kind: 'soul' | 'rules' | 'memory' }

/** Files Lotus may create or save from the editor (the core checks the same list). */
export const RULE_FILES = ['AGENTS.md', 'CLAUDE.md', '.cursorrules', '.github/copilot-instructions.md', 'SOUL.md', 'memory.md'];
export const isEditableRule = (rel: string) => RULE_FILES.includes(rel.replace(/\\/g, '/')) || /^\.lotus\/[\w .-]+\.md$/.test(rel.replace(/\\/g, '/')) || /^\.cursor\/rules\/[\w .-]+\.mdc$/.test(rel.replace(/\\/g, '/'));

export const NEW_RULES_TEMPLATE = `# Rules for this folder

Lotus reads this file in every chat that uses this folder.

- Answer in plain words.
- Ask before changing or deleting files.
`;

/** The rules files a reply follows (on, and not switched off for this chat). */
export function rulesInUse<T extends ContextFile>(files: T[], off: string[] | undefined): T[] {
  return files.filter((f) => f.kind === 'rules' && !off?.includes(f.rel));
}

export function rulesSign(files: ContextFile[], off: string[] | undefined): string | null {
  const on = rulesInUse(files, off);
  if (!on.length) return null;
  return on.length === 1 ? `Rules: ${on[0].rel}` : `Rules: ${on.length} files`;
}
