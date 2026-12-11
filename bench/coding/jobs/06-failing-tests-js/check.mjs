import { test, imp, sh, read, assert } from '../../lib/kit.mjs';
test('npm test passes', () => { const r = sh(process.execPath, ['--test']); return r.code === 0 || `tests still fail: ${(r.out + r.err).split('\n').filter((l) => /^not ok/.test(l)).join('; ').slice(0, 200)}`; });
test('the tests were not weakened', () => { const t = read('test/text.test.js') ?? ''; return (t.includes("'abcde...'") && t.includes("'Hello World'") && t.includes('), 3)') && t.includes('), 0)')) || 'test file was changed'; });
test('capitalize lowercases the rest', async () => assert.equal((await imp('src/text.js')).capitalize('mARIA'), 'Maria'));
test('truncate to 5', async () => assert.equal((await imp('src/text.js')).truncate('Lisbon city', 5), 'Li...'));
test('countWords with tabs and newlines', async () => assert.equal((await imp('src/text.js')).countWords('a\tb\nc'), 3));
