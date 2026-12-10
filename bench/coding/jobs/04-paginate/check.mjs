import { test, imp, assert } from '../../lib/kit.mjs';
const items = Array.from({ length: 25 }, (_, i) => i + 1);
test('25 photos make 3 pages', async () => assert.equal((await imp('pages.js')).pageCount(25, 10), 3));
test('page 3 has the last 5', async () => assert.deepEqual((await imp('pages.js')).getPage(items, 3), [21, 22, 23, 24, 25]));
test('page 1 has the first 10', async () => assert.deepEqual((await imp('pages.js')).getPage(items, 1), items.slice(0, 10)));
test('20 photos make exactly 2 pages', async () => assert.equal((await imp('pages.js')).pageCount(20, 10), 2));
test('page past the end is empty', async () => assert.deepEqual((await imp('pages.js')).getPage(items, 4), []));
test('no photos, no pages', async () => assert.equal((await imp('pages.js')).pageCount(0, 10), 0));
