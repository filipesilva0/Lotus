// 0.33 Agents, part 2: documents with page numbers, web sources and bot checks, memory "why" and map.
import { afterAll, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db';
import { listMemories, putMemories } from '../src/memory';
import type { ToolCtx } from '../src/agent/types';
import { docsRead, docsSearch, documentsIn } from '../src/tools/docs';
import { BROWSER_READ, webRead } from '../src/tools/web';
import { pageList, pagesOf, passagesOf, searchPassages, terms } from '../../src/lib/docSearch';
import { isBotWall, siteOf, sourceQuality } from '../../src/chat/webCore';
import { buildMemoryGraph, neighbours, topicWords } from '../../src/memory/graph';
// These two window modules use browser types the core's type check leaves out, so they load at run time.
const WIN = { learn: '../../src/memory/learn', helpers: '../../src/chat/helpers' };
type Learn = { parseMemoryOps: (raw: unknown, cur: MemoryItem[], chat?: string) => { add: { why?: string }[] } };
type Helpers = { contextPayload: (items: ContextItem[], force: string[], budget: number, query: string) => string };
import type { ContextItem, MemoryItem } from '../../src/types/lotus';

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), `lotus-v33d-${p}-`)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows: a file still open */ } } });
const FIX = join(import.meta.dir, 'fixtures', 'docs');

describe('docSearch', () => {
  test('pages come from the PDF and slide markers; other text is cut into parts', () => {
    const p = pagesOf('## Page 1\nalpha\n## Page 2\nbeta gamma', 'pdf');
    expect(p.map((x) => x.label)).toEqual(['page 1', 'page 2']);
    expect(pagesOf('## Slide 3\nhi', 'pptx')[0]).toMatchObject({ label: 'slide 3', n: 3 });
    expect(pagesOf('## Budget\n1,2\n## Costs\n3', 'xlsx').map((x) => x.label)).toEqual(['sheet Budget', 'sheet Costs']);
    const long = Array.from({ length: 20 }, (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`).join('\n\n');
    const parts = pagesOf(long, 'docx');
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0].label).toBe('part 1');
  });
  test('BM25 finds the page that answers, a long page keeps its number, filler words are left out', () => {
    const pages = [
      { label: 'page 1', n: 1, text: 'Introduction to the company and its people.' },
      { label: 'page 2', n: 2, text: `${'Filler text about nothing much. '.repeat(60)} The refund policy lasts 30 days from delivery.` },
      { label: 'page 3', n: 3, text: 'Shipping takes five working days.' },
    ];
    const ps = passagesOf('terms.pdf', pages, 400);
    expect(ps.filter((p) => p.n === 2).length).toBeGreaterThan(1);
    const hits = searchPassages(ps, 'how long is the refund policy?', 3);
    expect(hits[0]).toMatchObject({ file: 'terms.pdf', label: 'page 2' });
    expect(hits[0].snippet).toContain('refund');
    expect(terms('what is the refund policy')).toEqual(['refund', 'policy']);
    expect(searchPassages(ps, 'the and of', 3)).toEqual([]);
  });
  test('page lists', () => {
    expect(pageList('3-5')).toEqual([3, 4, 5]);
    expect(pageList('1, 7, 9-10')).toEqual([1, 7, 9, 10]);
    expect(pageList('slide 2')).toEqual([2]);
    expect(pageList('')).toEqual([]);
  });
});

describe('docs.search and docs.read', () => {
  const folder = tmp('docs');
  copyFileSync(join(FIX, 'sample.pdf'), join(folder, 'sample.pdf'));
  mkdirSync(join(folder, 'notes'));
  writeFileSync(join(folder, 'notes', 'trip.md'), '# Trip\n\nThe hotel in Lisbon is booked for three nights.');
  mkdirSync(join(folder, 'node_modules'));
  writeFileSync(join(folder, 'node_modules', 'x.md'), 'Lisbon hotel in a skipped folder');
  const ctx = { folders: [folder], signal: new AbortController().signal, progress: () => undefined } as unknown as ToolCtx;

  test('a whole folder is searched (build folders skipped), with file and page', async () => {
    expect(documentsIn(folder).map((f) => f.replace(folder, '')).sort()).toEqual(['/notes/trip.md', '/sample.pdf'].map((p) => p.replace(/\//g, require('node:path').sep)));
    const r = await docsSearch.run({ query: 'second page' }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('sample.pdf, page 2');
    const h = await docsSearch.run({ query: 'Lisbon hotel' }, ctx);
    expect(h.text).toContain('trip.md');
    expect(h.text).not.toContain('node_modules');
  }, 30_000);
  test('docs.read reads the pages asked for; outside folders are refused', async () => {
    const r = await docsRead.run({ path: join(folder, 'sample.pdf'), pages: '2' }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('page 2');
    expect(r.text).toContain('Second page text');
    expect(r.text).not.toContain('Hello from page one');
    expect((await docsRead.run({ path: join(folder, 'sample.pdf'), pages: '9' }, ctx)).ok).toBe(false);
    expect((await docsRead.run({ path: '/etc/hosts' }, ctx)).ok).toBe(false);
  }, 30_000);
});

describe('web sources and bot checks', () => {
  test('bot walls are spotted; real pages are not', () => {
    expect(isBotWall('Just a moment...', 'Checking your browser before accessing the site.')).toBe(true);
    expect(isBotWall('Recipe', 'Mix the flour and water. '.repeat(100))).toBe(false);
  });
  test('thin sources are named', () => {
    expect(siteOf('https://www.bbc.co.uk/news/x')).toBe('bbc.co.uk');
    const one = sourceQuality([{ url: 'https://a.com/1' }, { url: 'https://www.a.com/2' }, { url: 'https://a.com/3' }]);
    expect(one.thin).toBe(true);
    expect(one.note).toContain('a.com');
    expect(sourceQuality([{ url: 'https://a.com' }, { url: 'https://b.org' }, { url: 'https://c.net' }]).thin).toBe(false);
    expect(sourceQuality([]).thin).toBe(false);
  });
  test('web.read opens a blocked page in the browser when the user allowed it', async () => {
    const mk = (browserUse: boolean) => ({
      signal: new AbortController().signal, studio: tmp('web'),
      fetch: async () => new Response('Forbidden', { status: 403 }),
      kvGet: (k: string) => (k === 'lotus.settings.v1' ? JSON.stringify({ browserUse }) : null),
    }) as unknown as ToolCtx;
    BROWSER_READ.fn = async (url) => ({ url, title: 'Real page', text: 'The real text.' });
    try {
      const ok = await webRead.run({ url: 'https://example.com/a' }, mk(true));
      expect(ok.ok).toBe(true);
      expect(ok.text).toContain('The real text.');
      const off = await webRead.run({ url: 'https://example.com/a' }, mk(false));
      expect(off.ok).toBe(false);
      expect(off.text).toContain('blocks automatic readers');
    } finally { BROWSER_READ.fn = null; }
  });
});

describe('memory why and map', () => {
  test('reflection keeps why it remembered, and the chat it came from', async () => {
    const { parseMemoryOps } = (await import(WIN.learn)) as Learn;
    const ops = parseMemoryOps({ add: [{ text: 'Prefers metric units in recipes', why: 'They asked to convert cups to grams' }] }, []);
    expect(ops.add[0].why).toBe('They asked to convert cups to grams');
  });
  test('the database keeps why and from_chat (migration 5)', () => {
    const db = openDb(tmp('db'));
    putMemories(db, [{ id: 'm1', kind: 'memory', text: 'Lives in Porto', source: 'auto', uses: 0, ts: 1, updated: 1, why: 'Said so', fromChat: 'chat1' }]);
    expect(listMemories(db)[0]).toMatchObject({ why: 'Said so', fromChat: 'chat1' });
    putMemories(db, [{ id: 'm1', kind: 'memory', text: 'Lives in Porto, Portugal', source: 'auto', uses: 0, ts: 1, updated: 2 }]);
    expect(listMemories(db)[0]).toMatchObject({ text: 'Lives in Porto, Portugal', why: 'Said so' });
    db.sql.close();
  });
  test('the map joins memories by shared topics, the same way every time', () => {
    const mems = [
      { id: 'a', kind: 'memory', text: 'Uses Python for data work', source: 'auto', ts: 1 },
      { id: 'b', kind: 'memory', text: 'Learning Python async', source: 'auto', ts: 2 },
      { id: 'c', kind: 'memory', text: 'Has a cat called Miso', source: 'auto', ts: 3 },
    ] as unknown as MemoryItem[];
    expect(topicWords('Uses Python for data work')).toContain('python');
    const g = buildMemoryGraph(mems, { width: 400, height: 300 });
    const g2 = buildMemoryGraph(mems, { width: 400, height: 300 });
    expect(g.nodes.map((n) => [n.x, n.y])).toEqual(g2.nodes.map((n) => [n.x, n.y]));
    expect(g.nodes.some((n) => n.id === 't:python')).toBe(true);
    const near = neighbours(g, 't:python');
    expect(near.has('a') && near.has('b')).toBe(true);
    expect(near.has('c')).toBe(false);
    for (const n of g.nodes) { expect(n.x).toBeGreaterThanOrEqual(0); expect(n.x).toBeLessThanOrEqual(400); }
  });
});

describe('big mounted files', () => {
  test('when it all doesn’t fit, the parts that match the message go, with page numbers', async () => {
    const { contextPayload } = (await import(WIN.helpers)) as Helpers;
    const chunks = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, on: true, page: `page ${i + 1}`, text: i === 21 ? 'The warranty covers water damage for two years.' : `Chapter text ${i} ${'lorem ipsum '.repeat(40)}` }));
    const items: ContextItem[] = [{ id: 'f', name: 'manual.pdf', kind: 'file', chunks }];
    const out = contextPayload(items, [], 3000, 'does the warranty cover water damage?');
    expect(out).toContain('warranty covers water damage');
    expect(out).toContain('page 22');
    expect(out.length).toBeLessThan(4500);
    const all = contextPayload(items, [], Infinity, 'warranty');
    expect(all).toContain('Chapter text 0');
  });
});
