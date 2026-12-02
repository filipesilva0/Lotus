// 0.36 (critique #2): how a chat request is laid out so the engine can keep what it has already read.
//
// llama.cpp, Ollama and LM Studio keep the start of the last request in memory and only read what is new.
// Up to 0.35 the memories and plugin skills picked for each message sat inside the system prompt, in front
// of the whole conversation, so they changed the start of every request and the engine re-read about 6,300
// tokens before each reply (9 seconds on a 12 GB card, minutes without a graphics card).
//
// Now:
//   * the system prompt is the same for every message (soul, personality, reply style, date, standing rules),
//   * what fits only this message (memories, past chats, skills, sources, mounted files, install or picture
//     help) goes with the newest message, as notes before the user's words,
//   * earlier messages are sent exactly as they were, so each request starts with the previous one.
// Pure (no React, no storage) so the core's tests check it.

import type { ChatMessage, ChatSession, LotusSettings } from '../types/lotus';
/** A chat turn as the engines take it (services/ollamaService ChatTurn; kept here so the core can import this file). */
export interface ChatTurn { role: 'system' | 'user' | 'assistant'; content: string; images?: string[] }
import { findPersonality, personalityBlock } from './personalities';
import { replyStyleBlock, replyStyleOf } from './replyStyle';
import { LANGUAGE_RULE } from './language';
import { CHOICES_INSTRUCTIONS } from './choices';

export const TOOLS_NOTE = '\n\nYou can organise things for the user with your tools: task.add for a single to-do, todo.create for a to-do list or checklist, routine.add to schedule something you will do by yourself on a schedule (a cron job: daily summaries, weekly reviews), and routine.once for something to do or remind once at a later time ("at 6 pm…", "remind me tomorrow…"). To calculate, check code or work with data, run it with code.run instead of guessing. Use them when the user asks, then say what you added. Your soul (this system prompt\'s persona) can change too: when the user asks you to be different from now on (name, personality, tone, standing rules), use soul.update; for facts about the user use memory.save (layer "short" for things that matter only for now, "chat" for notes about this conversation).';

/** Lotus's notes ride with the user's message between these lines; the model is told the user didn't write them. */
export const NOTES_OPEN = '<lotus_notes>\n(Notes from Lotus for this message only. The user did not write them and can\'t see them. Use what helps; don\'t mention them. Reply in the language of the user\'s own words after them.)';
export const NOTES_CLOSE = '\n</lotus_notes>\n\n';

/** Today's date as the system prompt says it (changes once a day, so the prompt stays the same all day). */
export const todayLine = (d = new Date()) => `\n\nToday's date is ${d.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`;

/** The system prompt every message of a chat shares. Nothing in it depends on the message. */
export function stableSystem(s: Pick<LotusSettings, 'systemPrompt' | 'personalities' | 'replyStyle' | 'agentTools'>, chat: Pick<ChatSession, 'personalityId' | 'replyStyle'>, today = new Date()): string {
  let system = `${s.systemPrompt}${personalityBlock(findPersonality(s.personalities, chat.personalityId))}${replyStyleBlock(replyStyleOf(chat.replyStyle, s.replyStyle))}${todayLine(today)} Format replies with GitHub Flavored Markdown when it helps (tables, task lists, code blocks).${LANGUAGE_RULE}`;
  system += CHOICES_INSTRUCTIONS;
  if (s.agentTools !== false) system += TOOLS_NOTE;
  return system;
}

/** The conversation so far, exactly as it was sent before (so the engine finds it already read). */
export function historyTurns(history: Pick<ChatMessage, 'role' | 'content' | 'images'>[]): ChatTurn[] {
  return history.filter((m) => m.content || m.images?.length).map((m) => ({ role: m.role === 'system' ? 'system' : m.role, content: m.content, images: m.images }) as ChatTurn);
}

/** Puts this message's notes in front of the newest user message (the system prompt stays as it is). */
export function withNotes(turns: ChatTurn[], notes: string): ChatTurn[] {
  const text = notes.trim();
  if (!text) return turns;
  let k = turns.length - 1;
  while (k >= 0 && turns[k].role !== 'user') k--;
  // No user message at all: the notes go as one.
  if (k < 0) return [...turns, { role: 'user', content: `${NOTES_OPEN}\n${text}${NOTES_CLOSE}` }];
  const out = turns.slice();
  out[k] = { ...out[k], content: `${NOTES_OPEN}\n${text}${NOTES_CLOSE}${out[k].content}` };
  return out;
}

/** A user message without Lotus's notes (what the user really wrote). */
export const withoutNotes = (content: string) => content.replace(/^<lotus_notes>[\s\S]*?<\/lotus_notes>\n*/, '');
