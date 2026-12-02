// Long-term memory store used by chat, tasks and skills.
// In the desktop app everything lives in lotus.db, owned by the lotusd core (core/src/memory.ts), with
// SQLite FTS5 full-text search.
// In a plain browser (vite preview, tests) a localStorage + word-matching fallback keeps the UI working.
// One shared instance; React components subscribe with `useMemoryStore()`.

import { useSyncExternalStore } from 'react';
import { onCoreEvent, rpc } from '../lib/core';
import { kv, storeMode } from '../lib/store';
import { MemoryItem } from '../types/lotus';
import { skillFits } from './skillMatch';
import { tierOf } from './layers';
import type { MemoryTier } from '../types/lotus';

export interface Skill {
  id: string;
  name: string;
  description: string;
  whenToUse: string;
  /** Markdown: steps, pitfalls, how to check the result. */
  body: string;
  tags: string[];
  version: number;
  /** Times it was loaded into a reply, and times the user confirmed it worked. */
  uses: number;
  wins: number;
  enabled: boolean;
  /** 'auto' = written by Lotus; 'user' = written or edited by the user. */
  origin: 'auto' | 'user';
  created: number;
  updated: number;
  /** Change notes, newest last (kept short). */
  history?: { at: number; note: string }[];
}

export interface SessionHit { id: string; sessionId: string; title: string; role: string; snippet: string; ts: number; score: number }
export interface IndexedMsg { id: string; sessionId: string; title: string; role: string; content: string; ts: number }
export interface MemoryStatus { native: boolean; fts5: boolean; path: string; messages: number; memories: number; skills: number }

// ── word matching shared by the browser fallback and tests ─────────────────

const STOP = new Set('the and for are but not you your with this that was what how can could would should have has had from they them then than there here about into just like please want need make does did its it\'s our out who why when where which will all any some one get got use using me my is it to of in on a an be do so if or as at by we i'.split(' '));

/** Same filtering as the Rust `fts_query`: up to 12 distinct lowercase words. */
export function queryWords(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[^\p{L}\p{N}]+/u)) {
    const w = raw.toLowerCase();
    if ([...w].length < 2 || STOP.has(w) || out.includes(w)) continue;
    out.push(w);
    if (out.length === 12) break;
  }
  return out;
}

/** How many query words (as prefixes of a word) appear in `text`. */
export function matchScore(words: string[], text: string): number {
  const toks = new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u));
  let n = 0;
  for (const w of words) { for (const t of toks) { if (t.startsWith(w)) { n++; break; } } }
  return n;
}

// ── backends ────────────────────────────────────────────────────────────────

interface Backend {
  status(): Promise<MemoryStatus>;
  index(msgs: IndexedMsg[]): Promise<void>;
  forgetSession(id: string): Promise<void>;
  wipeHistory(): Promise<void>;
  search(query: string, exclude: string, limit: number): Promise<SessionHit[]>;
  listMemories(): Promise<MemoryItem[]>;
  putMemories(items: MemoryItem[]): Promise<void>;
  deleteMemory(id: string): Promise<void>;
  searchMemories(query: string, limit: number, f?: MemoryFilter): Promise<string[]>;
  touchMemories(ids: string[]): Promise<void>;
  listSkills(): Promise<Skill[]>;
  putSkill(s: Skill): Promise<string | undefined>;
  deleteSkill(id: string): Promise<void>;
  searchSkills(query: string, limit: number): Promise<string[]>;
}

interface SkillRow { id: string; name: string; description: string; whenToUse: string; body: string; tags: string[]; version: number; uses: number; wins: number; enabled: boolean; origin: string; created: number; updated: number }
interface MemRow { id: string; kind: string; text: string; source: string; uses: number; ts: number; updated: number; tier?: string; chatId?: string | null; lastUsed?: number | null; why?: string | null; fromChat?: string | null; about?: string | null; folderId?: string | null }
/** Which memories a search may return: some layers only; chat notes only of `chatId`. */
export interface MemoryFilter { tiers?: MemoryTier[]; chatId?: string; /** 0.37 */ folderId?: string }

const fromRow = (r: MemRow): MemoryItem => ({
  id: r.id, kind: r.kind === 'instruction' ? 'instruction' : 'memory', text: r.text, source: r.source === 'auto' ? 'auto' : 'user', uses: r.uses, ts: r.ts, updated: r.updated,
  tier: tierOf({ tier: r.tier as MemoryTier }), ...(r.chatId ? { chatId: r.chatId } : {}), ...(r.lastUsed ? { lastUsed: r.lastUsed } : {}), ...(r.why ? { why: r.why } : {}), ...(r.fromChat ? { fromChat: r.fromChat } : {}),
  ...(r.about === 'work' ? { about: 'work' as const } : {}), ...(r.folderId ? { folderId: r.folderId } : {}),
});
const toRow = (m: MemoryItem) => ({ id: m.id, kind: m.kind, text: m.text, source: m.source ?? 'user', uses: m.uses ?? 0, ts: m.ts, updated: m.updated ?? m.ts, tier: tierOf(m), chatId: tierOf(m) === 'chat' ? m.chatId ?? null : null, lastUsed: m.lastUsed ?? null, why: m.why ?? null, fromChat: m.fromChat ?? null, about: m.about ?? null, folderId: tierOf(m) === 'chat' ? m.folderId ?? null : null });
const passes = (m: MemoryItem, f: MemoryFilter = {}) => (!f.tiers?.length || f.tiers.includes(tierOf(m))) && (tierOf(m) !== 'chat' || (!!f.chatId && m.chatId === f.chatId) || (!!f.folderId && m.folderId === f.folderId));

const SKILL_META = 'lotus.skills.meta.v1'; // change history is UI-only metadata, kept beside the DB

const coreBackend: Backend = {
  status: async () => ({ native: true, ...(await rpc<Omit<MemoryStatus, 'native'>>('mem_status'))! }),
  index: async (messages) => { await rpc('mem_index', { messages }); },
  forgetSession: async (sessionId) => { await rpc('mem_forget_session', { sessionId }); },
  wipeHistory: async () => { await rpc('mem_wipe_history'); },
  search: async (query, excludeSession, limit) => (await rpc<SessionHit[]>('mem_search', { query, excludeSession, limit })) ?? [],
  listMemories: async () => ((await rpc<MemRow[]>('memories_list')) ?? []).map(fromRow),
  putMemories: async (items) => { await rpc('memories_put', { items: items.map(toRow) }); },
  deleteMemory: async (id) => { await rpc('memories_delete', { id }); },
  searchMemories: async (query, limit, f = {}) => (await rpc<string[]>('memories_search', { query, limit, tiers: f.tiers, chatId: f.chatId, folderId: f.folderId })) ?? [],
  touchMemories: async (ids) => { await rpc('memories_touch', { ids }); },
  listSkills: async () => {
    const meta = readMeta();
    return ((await rpc<SkillRow[]>('skills_list')) ?? []).map((r) => ({ ...r, origin: r.origin === 'user' ? 'user' : 'auto', history: meta[r.id] }));
  },
  putSkill: async (s) => {
    const { history, ...row } = s;
    writeMeta(s.id, history);
    return rpc<string>('skills_put', { skill: row });
  },
  deleteSkill: async (id) => { writeMeta(id, undefined); await rpc('skills_delete', { id }); },
  searchSkills: async (query, limit) => (await rpc<string[]>('skills_search', { query, limit })) ?? [],
};

function readMeta(): Record<string, Skill['history']> { try { return JSON.parse(kv.getItem(SKILL_META) || '{}'); } catch { return {}; } }
function writeMeta(id: string, h: Skill['history'] | undefined) {
  const m = readMeta();
  if (h?.length) m[id] = h.slice(-12); else delete m[id];
  try { kv.setItem(SKILL_META, JSON.stringify(m)); } catch { /* quota */ }
}

/** Browser fallback: memories and skills in localStorage, chat index in memory for this tab. */
function webBackend(): Backend {
  const load = <T,>(k: string): T[] => { try { return JSON.parse(kv.getItem(k) || '[]'); } catch { return []; } };
  const save = (k: string, v: unknown) => { try { kv.setItem(k, JSON.stringify(v)); } catch { /* quota */ } };
  const MEM = 'lotus.memory.v1', SK = 'lotus.skills.v1';
  const idx = new Map<string, IndexedMsg>();
  return {
    status: async () => ({ native: false, fts5: false, path: 'browser storage', messages: idx.size, memories: load(MEM).length, skills: load(SK).length }),
    index: async (msgs) => { msgs.forEach((m) => (m.content.trim() ? idx.set(m.id, m) : idx.delete(m.id))); },
    forgetSession: async (id) => { [...idx.values()].filter((m) => m.sessionId === id).forEach((m) => idx.delete(m.id)); save(MEM, load<MemoryItem>(MEM).filter((m) => !(tierOf(m) === 'chat' && m.chatId === id))); },
    wipeHistory: async () => idx.clear(),
    search: async (query, exclude, limit) => {
      const w = queryWords(query);
      if (!w.length) return [];
      return [...idx.values()].filter((m) => m.sessionId !== exclude)
        .map((m) => ({ m, s: matchScore(w, `${m.title} ${m.content}`) })).filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || b.m.ts - a.m.ts).slice(0, limit)
        .map(({ m, s }) => ({ id: m.id, sessionId: m.sessionId, title: m.title, role: m.role, snippet: m.content.slice(0, 220), ts: m.ts, score: s }));
    },
    listMemories: async () => load<MemoryItem>(MEM),
    putMemories: async (items) => { const cur = load<MemoryItem>(MEM); items.forEach((it) => { const i = cur.findIndex((x) => x.id === it.id); if (i >= 0) cur[i] = it; else cur.push(it); }); save(MEM, cur); },
    deleteMemory: async (id) => save(MEM, load<MemoryItem>(MEM).filter((x) => x.id !== id)),
    searchMemories: async (query, limit, f) => { const w = queryWords(query); return load<MemoryItem>(MEM).filter((m) => passes(m, f)).map((m) => ({ id: m.id, s: matchScore(w, m.text) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.id); },
    touchMemories: async (ids) => { const now = Date.now(); save(MEM, load<MemoryItem>(MEM).map((m) => (ids.includes(m.id) ? { ...m, uses: (m.uses ?? 0) + 1, lastUsed: now } : m))); },
    listSkills: async () => load<Skill>(SK),
    putSkill: async (s) => { const cur = load<Skill>(SK).filter((x) => x.id !== s.id); save(SK, [s, ...cur]); return undefined; },
    deleteSkill: async (id) => save(SK, load<Skill>(SK).filter((x) => x.id !== id)),
    searchSkills: async (query, limit) => { const w = queryWords(query); return load<Skill>(SK).filter((s) => skillFits(query, s)).map((s) => ({ id: s.id, s: matchScore(w, `${s.name} ${s.name} ${s.whenToUse} ${s.description}`) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.id); },
  };
}

// Chosen per call: initStore() decides before the app renders whether the core is running.
const web = webBackend();
const be = (): Backend => (storeMode() === 'core' ? coreBackend : web);

// ── shared state ────────────────────────────────────────────────────────────

interface State { memories: MemoryItem[]; skills: Skill[]; status: MemoryStatus | null; loaded: boolean; error: string | null }
let state: State = { memories: [], skills: [], status: null, loaded: false, error: null };
const subs = new Set<() => void>();
const set = (p: Partial<State>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };

let loading: Promise<void> | null = null;

/** Loads memories and skills once; moves memories saved by older versions (localStorage) into the database. */
export function loadMemory(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    try {
      let memories = await be().listMemories();
      if (storeMode() === 'core' && !memories.length) {
        try {
          const legacy = JSON.parse(kv.getItem('lotus.memory.v1') || '[]') as MemoryItem[];
          if (legacy.length) { await be().putMemories(legacy.map((m) => ({ ...m, source: m.source ?? 'user' }))); memories = await be().listMemories(); kv.removeItem('lotus.memory.v1'); }
        } catch { /* keep going */ }
      }
      const skills = await be().listSkills();
      const status = await be().status().catch(() => null);
      set({ memories, skills, status, loaded: true, error: null });
    } catch (e) {
      set({ loaded: true, error: `The memory database could not be opened: ${(e as Error).message}` });
    }
  })();
  return loading;
}

const refreshStatus = () => { void be().status().then((status) => set({ status })).catch(() => undefined); };

export const memoryStore = {
  get: () => state,
  /** Re-reads memories (the agent saved one in the core). */
  async reload() {
    try { set({ memories: await be().listMemories() }); refreshStatus(); } catch { /* keep what we have */ }
  },
  subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; },

  // memory items
  async putMemories(items: MemoryItem[]) {
    if (!items.length) return;
    const map = new Map(state.memories.map((m) => [m.id, m]));
    items.forEach((m) => map.set(m.id, m));
    set({ memories: [...map.values()].sort((a, b) => a.ts - b.ts) });
    await be().putMemories(items).catch((e) => set({ error: `Could not save memory: ${(e as Error).message}` }));
    refreshStatus();
  },
  async deleteMemory(id: string) {
    set({ memories: state.memories.filter((m) => m.id !== id) });
    await be().deleteMemory(id).catch(() => undefined);
    refreshStatus();
  },
  /** Replace the whole list (inspector edits): deletes what is gone, saves what is new or changed. */
  async setMemories(list: MemoryItem[]) {
    const keep = new Set(list.map((m) => m.id));
    const gone = state.memories.filter((m) => !keep.has(m.id));
    const changed = list.filter((m) => { const o = state.memories.find((x) => x.id === m.id); return !o || o.text !== m.text || o.kind !== m.kind || tierOf(o) !== tierOf(m); });
    set({ memories: list });
    await Promise.all(gone.map((m) => be().deleteMemory(m.id).catch(() => undefined)));
    if (changed.length) await be().putMemories(changed).catch(() => undefined);
    refreshStatus();
  },
  searchMemories: (q: string, limit = 8, f?: MemoryFilter) => be().searchMemories(q, limit, f).catch(() => [] as string[]),
  /** A reply recalled these: count the use (short-term items that keep coming up move to long-term). */
  async touch(ids: string[]) {
    if (!ids.length) return;
    const now = Date.now();
    set({ memories: state.memories.map((m) => (ids.includes(m.id) ? { ...m, uses: (m.uses ?? 0) + 1, lastUsed: now } : m)) });
    await be().touchMemories(ids).catch(() => undefined);
  },
  /** Moves items to another layer (Assistant → Memory). Chat notes need the chat they belong to. */
  async moveTo(ids: string[], tier: MemoryTier, chatId?: string) {
    const now = Date.now();
    const items = state.memories.filter((m) => ids.includes(m.id)).map((m) => ({ ...m, tier, chatId: tier === 'chat' ? chatId ?? m.chatId : undefined, updated: now }));
    await memoryStore.putMemories(items);
  },

  // chat history index
  index: (msgs: IndexedMsg[]) => be().index(msgs).then(refreshStatus).catch(() => undefined),
  forgetSession: (id: string) => be().forgetSession(id).then(refreshStatus).catch(() => undefined),
  wipeHistory: () => be().wipeHistory().then(refreshStatus),
  searchSessions: (q: string, exclude: string, limit = 6) => be().search(q, exclude, limit).catch(() => [] as SessionHit[]),

  // skills
  async putSkill(s: Skill): Promise<string | undefined> {
    set({ skills: [s, ...state.skills.filter((x) => x.id !== s.id)] });
    try { const p = await be().putSkill(s); refreshStatus(); return p; }
    catch (e) { set({ error: `Could not save the skill: ${(e as Error).message}` }); return undefined; }
  },
  async deleteSkill(id: string) {
    set({ skills: state.skills.filter((s) => s.id !== id) });
    await be().deleteSkill(id).catch(() => undefined);
    refreshStatus();
  },
  searchSkills: (q: string, limit = 3) => be().searchSkills(q, limit).catch(() => [] as string[]),
  clearError: () => set({ error: null }),
};

export function useMemoryStore(): State {
  return useSyncExternalStore(memoryStore.subscribe, memoryStore.get, memoryStore.get);
}

// The agent's memory.save happens in the core; it says so on the event socket.
onCoreEvent((e) => { if (e.type === 'memory') void memoryStore.reload(); });
