// 0.37 (critique #5): memory kept story and project facts as "facts about you" and used them everywhere
// ("why is the sky blue" carried a novel's magic system). Now they stay with their chat (and its folder),
// recall needs the message to really fit, and the tidy-up moves old ones back to their chat.

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db';
import * as mem from '../src/memory';
import { parseTidy, pickRecall, planTidy } from '../../src/memory/layers';
import type { MemoryItem } from '../../src/types/lotus';
// learn.ts reaches the chat engine through browser code the core's type check leaves out, so it loads at run time.
const WIN = { learn: '../../src/memory/learn' };
const { parseMemoryOps } = (await import(WIN.learn)) as { parseMemoryOps: (raw: unknown, cur: MemoryItem[], chat?: string) => { add: { text: string; tier?: string; work?: boolean }[] } };

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }));
const NOW = Date.UTC(2026, 11, 2);
const item = (id: string, text: string, o: Partial<MemoryItem> = {}): MemoryItem => ({ id, text, kind: 'memory', ts: NOW, updated: NOW, source: 'auto', uses: 0, ...o });

describe('learning: the work is not the user', () => {
  test('"work" facts go to the chat\'s notes; without a chat they are not kept', () => {
    const raw = { add: [
      { kind: 'memory', about: 'work', layer: 'long', text: 'Hatsu is the human Patient Zero in the novel', why: 'You described your story' },
      { kind: 'memory', about: 'user', layer: 'long', text: 'Writes a science-fiction novel called Patient Zero' },
    ] };
    const ops = parseMemoryOps(raw, [], 'chat1');
    expect(ops.add.map((a) => [a.tier, !!a.work])).toEqual([['chat', true], ['long', false]]);
    expect(parseMemoryOps(raw, [], undefined).add.map((a) => a.text)).toEqual(['Writes a science-fiction novel called Patient Zero']);
  });
});

describe('recall', () => {
  const all = [
    item('w1', 'The Bio-Link magic system uses Neural Parasites', { tier: 'chat', chatId: 'chapter1', folderId: 'book', about: 'work' }),
    item('w2', 'Hatsu is the human Patient Zero', { tier: 'chat', chatId: 'chapter1', folderId: 'book', about: 'work' }),
    item('own', 'This chat is about chapter 2', { tier: 'chat', chatId: 'chapter2' }),
  ];
  test('a book\'s notes reach its other chats when they fit, and never chats outside the folder', () => {
    const inBook = pickRecall(all, ['w1'], { chatId: 'chapter2', folderId: 'book', maxChars: 1400 });
    expect(inBook.chat.map((m) => m.id).sort()).toEqual(['own', 'w1']);
    const outside = pickRecall(all, ['w1', 'w2'], { chatId: 'other', maxChars: 1400 });
    expect(outside.chat).toEqual([]);
    expect(outside.long).toEqual([]);
  });
  test('past chats need more than one shared word ("why is the sky blue" vs. anything blue)', () => {
    const ws = mem.words('why is the sky blue');
    expect(ws).toEqual(['sky', 'blue']);
    expect(mem.enoughWords('Her eyes were blue as ice', ws)).toBe(false);
    expect(mem.enoughWords('The sky is blue because of Rayleigh scattering', ws)).toBe(true);
    // A remembered fact (one short sentence): one word of a short message is enough. Accents don't count.
    expect(mem.enoughWords('Likes Warframe', mem.words('warframe builds'), true)).toBe(true);
    expect(mem.enoughWords('Mora em Lisboa, perto da estação', mem.words('estacao'), true)).toBe(true);
  });
});

describe('storage and tidy-up', () => {
  test('about and folder are kept in lotus.db and folder notes are searched with the folder', () => {
    const d = mkdtempSync(join(tmpdir(), 'lotus-v037-')); dirs.push(d);
    const db = openDb(d);
    mem.putMemories(db, [{ id: 'w1', kind: 'memory', text: 'Neural Parasites power the Bio-Link magic', source: 'auto', uses: 0, ts: 1, updated: 1, tier: 'chat', chatId: 'c1', about: 'work', folderId: 'book' }]);
    expect(mem.listMemories(db)[0]).toMatchObject({ about: 'work', folderId: 'book', tier: 'chat' });
    expect(mem.searchMemories(db, 'neural parasites', 5, { chatId: 'c2', folderId: 'book' })).toEqual(['w1']);
    expect(mem.searchMemories(db, 'neural parasites', 5, { chatId: 'c2' })).toEqual([]);
  });
  test('the tidy-up names old story facts; only learned facts from a chat can move back', () => {
    const items = [item('a', 'Hatsu is the human Patient Zero', { fromChat: 'c1' }), item('b', 'Lives in Porto'), item('c', 'Always answer briefly', { kind: 'instruction', fromChat: 'c1' })];
    expect(parseTidy({ merge: [], promote: [], work: ['a', 'b', 'c'] }, items, () => false).work).toEqual(['a']);
  });
  test('a folder\'s notes outlive the chat they came from while the folder has chats', () => {
    const note = item('n', 'The Bio-Link magic system', { tier: 'chat', chatId: 'gone', folderId: 'book', about: 'work' });
    expect(planTidy([note], { now: NOW, liveChats: new Set(['c2']), liveFolders: new Set(['book']) }).remove).toEqual([]);
    expect(planTidy([note], { now: NOW, liveChats: new Set(['c2']), liveFolders: new Set() }).remove).toEqual(['n']);
  });
});
