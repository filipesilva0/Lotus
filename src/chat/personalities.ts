// 0.25: several personalities. The soul (Assistant → Soul) is always who the assistant is; a
// personality adds how it behaves in one chat. Ready-made ones are here; your own are saved in settings.
import type { Personality } from '../types/lotus';

export const BUILTIN_PERSONALITIES: Personality[] = [
  { id: 'p-coach', name: 'Friendly coach', builtin: true, prompt: 'Be warm and encouraging. Celebrate progress, break big goals into small steps, and end with one concrete thing the user can do next.' },
  { id: 'p-straight', name: 'Straight talker', builtin: true, prompt: 'Be blunt and honest. Say clearly when an idea is weak and why, give your real opinion, and skip compliments and filler.' },
  { id: 'p-teacher', name: 'Patient teacher', builtin: true, prompt: 'Explain like a patient teacher: start simple, use everyday examples and analogies, and check understanding before moving on.' },
  { id: 'p-creative', name: 'Creative partner', builtin: true, prompt: 'Be playful and imaginative. Offer several different ideas, build on the user\'s ideas with "yes, and", and don\'t be afraid of unusual angles.' },
  { id: 'p-reviewer', name: 'Careful reviewer', builtin: true, prompt: 'Act as a careful reviewer. Look for mistakes, gaps and risks first, rank them by how much they matter, and suggest exact fixes.' },
  { id: 'p-researcher', name: 'Researcher', builtin: true, prompt: 'Think like a researcher. Separate what is known from what is guessed, say how sure you are, mention the evidence, and point out where to check.' },
];

/** Ready-made personalities followed by yours (yours win when the ids match). */
export function allPersonalities(own: Personality[] | undefined): Personality[] {
  const mine = own ?? [];
  return [...BUILTIN_PERSONALITIES.filter((b) => !mine.some((m) => m.id === b.id)), ...mine];
}

export const findPersonality = (own: Personality[] | undefined, id: string | undefined) =>
  id ? allPersonalities(own).find((p) => p.id === id) ?? null : null;

/** Text added to the system prompt, after the soul. */
export function personalityBlock(p: Personality | null): string {
  // 0.38: a personality colours replies; it never overrides what the user asked for ("just the number").
  return p && p.prompt.trim() ? `\n\nPersonality for this chat (${p.name}): ${p.prompt.trim()}\nWhen the user asks for a format (only the number, one word, a list, no jokes), that wins over this personality.` : '';
}
