// 0.51 (coding task 8, shared with novels): long jobs keep working when the conversation outgrows the
// model's memory. Before every model turn, a job whose messages would fill most of the context gets
// "compacted": old tool results are shortened first, and if that is not enough the oldest turns are
// folded into one short digest (Lotus's notes of what was done) on the user's first message. The
// system prompt, the request and the newest turns are always kept word for word.

import type { WireMsg } from './llm';

/** A rough token count (about 3.5 characters per token for English and code; safe for small models). */
export const tokensOf = (s: string) => Math.ceil((s ?? '').length / 3.5);

export function messagesTokens(ms: WireMsg[]): number {
  let n = 0;
  for (const m of ms) {
    n += 4 + tokensOf(m.content);
    if (m.role === 'assistant' && m.tool_calls) for (const c of m.tool_calls) n += 8 + tokensOf(JSON.stringify(c.function.arguments ?? {}));
    if ((m.role === 'user' || m.role === 'system') && m.images?.length) n += 800 * m.images.length;
  }
  return n;
}

/** Said in place of an older tool result that was shortened. */
export const SHORTENED = '[…older result shortened by Lotus to make room; use the tool again if you need it]';
/** Starts the digest of folded turns. */
export const NOTES_HEAD = '(Lotus work notes) Earlier steps of this job were folded to make room. What they did:';

const SHORT_KEEP = 400;
const isToolResult = (m: WireMsg) => m.role === 'tool' || (m.role === 'user' && /^Tool result for /.test(m.content));

/** Shortens long strings inside tool-call arguments (a whole file written earlier). */
function shortArgs(v: unknown): unknown {
  if (typeof v === 'string') return v.length > SHORT_KEEP ? `${v.slice(0, 200)}… [${v.length.toLocaleString('en-US')} characters, shortened]` : v;
  if (Array.isArray(v)) return v.map(shortArgs);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shortArgs(x)]));
  return v;
}

/** One line for a folded turn: what the model called and the first line of each result. */
function digestTurn(turn: WireMsg[]): string[] {
  const out: string[] = [];
  for (const m of turn) {
    if (m.role === 'assistant') {
      for (const c of m.tool_calls ?? []) {
        const args = Object.entries(c.function.arguments ?? {}).filter(([, v]) => typeof v !== 'object' || v === null).map(([k, v]) => `${k}=${String(v).replace(/\s+/g, ' ').slice(0, 60)}`).join(', ');
        out.push(`- ${c.function.name}(${args})`);
      }
      const said = m.content.replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').replace(/\s+/g, ' ').trim();
      if (!m.tool_calls?.length && said) out.push(`- said: ${said.slice(0, 160)}`);
    } else if (isToolResult(m)) {
      const first = m.content.replace(/^Tool result for [^:]+:\s*/, '').split('\n').find((l) => l.trim()) ?? '';
      if (out.length) out[out.length - 1] += ` → ${first.trim().slice(0, 140)}`;
    }
  }
  return out;
}

export interface Compacted { messages: WireMsg[]; changed: boolean; shortened: number; folded: number; tokens: number }

/**
 * Makes the conversation fit `budget` tokens. Keeps messages[0] (system), the first user message and
 * the last `keepLast` messages as they are; shortens older tool results, then folds whole older turns
 * (an assistant message and the results after it) into a digest. Roles keep alternating (some chat
 * templates refuse two user messages in a row), so the digest joins the first user message.
 */
export function compact(messages: WireMsg[], budget: number, keepLast = 8): Compacted {
  let ms = messages.map((m) => ({ ...m })) as WireMsg[];
  let tokens = messagesTokens(ms);
  const none = { messages, changed: false, shortened: 0, folded: 0, tokens };
  if (tokens <= budget) return none;
  const firstUser = ms.findIndex((m) => m.role === 'user');
  if (firstUser < 0) return none;
  const tailStart = () => Math.max(firstUser + 1, ms.length - keepLast);

  // 1. Older tool results and tool-call arguments get short.
  let shortened = 0;
  for (let i = firstUser + 1; i < tailStart() && tokens > budget; i++) {
    const m = ms[i];
    if (isToolResult(m) && m.content.length > SHORT_KEEP + 80 && !m.content.endsWith(SHORTENED)) {
      ms[i] = { ...m, content: `${m.content.slice(0, SHORT_KEEP)}\n${SHORTENED}` } as WireMsg;
      shortened++;
    } else if (m.role === 'assistant' && m.tool_calls?.length) {
      const before = JSON.stringify(m.tool_calls);
      const calls = m.tool_calls.map((c) => ({ function: { name: c.function.name, arguments: shortArgs(c.function.arguments) as Record<string, unknown> } }));
      if (JSON.stringify(calls) !== before) { ms[i] = { ...m, tool_calls: calls }; shortened++; }
    } else if (m.role === 'assistant' && m.content.length > 1500) {
      ms[i] = { ...m, content: `${m.content.slice(0, 600)}… [shortened]` };
      shortened++;
    }
    tokens = messagesTokens(ms);
  }
  if (tokens <= budget) return { messages: ms, changed: shortened > 0, shortened, folded: 0, tokens };

  // 2. Fold whole older turns, oldest first, into the digest. A turn starts at an assistant message.
  const lines: string[] = [];
  let folded = 0;
  let i = firstUser + 1;
  while (tokens > budget) {
    const end = tailStart();
    if (i >= end || ms[i]?.role !== 'assistant') break;
    let j = i + 1;
    while (j < ms.length && ms[j].role !== 'assistant') {
      // A plain user message (not a tool result) is a new request: never fold past it.
      if (ms[j].role === 'user' && !isToolResult(ms[j])) break;
      j++;
    }
    if (j > end || (j < ms.length && ms[j].role === 'user' && !isToolResult(ms[j]))) break;
    lines.push(...digestTurn(ms.slice(i, j)));
    ms = [...ms.slice(0, i), ...ms.slice(j)];
    folded++;
    tokens = messagesTokens(ms) + tokensOf(lines.join('\n')) + 20;
  }
  if (!folded) return { messages: ms, changed: shortened > 0, shortened, folded: 0, tokens: messagesTokens(ms) };
  const u = ms[firstUser] as Extract<WireMsg, { role: 'system' | 'user' }>;
  const prev = u.content.indexOf(`\n\n${NOTES_HEAD}`);
  const base = prev >= 0 ? u.content.slice(0, prev) : u.content;
  const old = prev >= 0 ? u.content.slice(prev + NOTES_HEAD.length + 2).split('\n').filter((l) => l.startsWith('- ')) : [];
  // Keep the newest 60 lines of notes; older ones are counted.
  const all = [...old, ...lines];
  const kept = all.length > 60 ? [`- (${all.length - 60} earlier steps not listed)`, ...all.slice(-60)] : all;
  ms[firstUser] = { ...u, content: `${base}\n\n${NOTES_HEAD}\n${kept.join('\n')}\n(The newest steps follow in full. Don't redo work these notes say is done.)` };
  return { messages: ms, changed: true, shortened, folded, tokens: messagesTokens(ms) };
}
