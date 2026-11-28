// 0.25: saved AI command templates. Type /summarise (or any name you saved) and the text after it is
// put into the saved prompt where {input} is. With no {input}, the text is added at the end.
import type { CommandTemplate } from '../types/lotus';

export const BUILTIN_TEMPLATES: CommandTemplate[] = [
  { id: 't-summarise', name: 'summarise', builtin: true, help: 'Summarise text in a few bullet points', prompt: 'Summarise this in 3 to 5 short bullet points, keeping names, numbers and decisions:\n\n{input}' },
  { id: 't-translate', name: 'translate', builtin: true, help: 'Translate text (add the language first)', prompt: 'Translate the following. If it starts with a language name, translate into that language; otherwise translate into English. Reply with the translation only.\n\n{input}' },
  { id: 't-explain', name: 'explain', builtin: true, help: 'Explain something in plain words', prompt: 'Explain this in plain words, as if to a smart friend who isn\'t an expert. Give one everyday example.\n\n{input}' },
  { id: 't-fix', name: 'fix', builtin: true, help: 'Fix spelling and grammar, keep your voice', prompt: 'Fix the spelling, grammar and punctuation of this text. Keep the meaning, tone and language. Reply with the corrected text only.\n\n{input}' },
  { id: 't-reply', name: 'reply', builtin: true, help: 'Draft a reply to a message', prompt: 'Draft a short, friendly reply to this message. Match its language and tone.\n\n{input}' },
];

/** Built-ins and yours; yours replace a built-in with the same id. */
export function allTemplates(own: CommandTemplate[] | undefined): CommandTemplate[] {
  const mine = own ?? [];
  return [...BUILTIN_TEMPLATES.filter((b) => !mine.some((m) => m.id === b.id)), ...mine];
}

/** A template name: lower-case letters, digits and dashes, 2 to 24 long. */
export const cleanTemplateName = (s: string) => s.trim().replace(/^\//, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);

/** Why a name can't be used, or null. `taken` = names of built-in commands and other templates. */
export function templateNameProblem(name: string, taken: string[]): string | null {
  if (name.length < 2) return 'Use at least 2 letters.';
  if (taken.includes(name)) return `/${name} is already a command.`;
  return null;
}

/** The message sent for `/name input`. */
export function expandTemplate(prompt: string, input: string): string {
  const arg = input.trim();
  if (/\{input\}/.test(prompt)) return prompt.replace(/\{input\}/g, arg).replace(/\n{3,}/g, '\n\n').trim();
  return arg ? `${prompt.trim()}\n\n${arg}` : prompt.trim();
}
