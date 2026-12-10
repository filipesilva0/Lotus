import { test, project, assert } from '../../lib/kit.mjs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const load = () => { const req = createRequire(join(project, 'x.js')); const p = req.resolve('./slug.js'); delete req.cache[p]; return req('./slug.js'); };
test('accents and symbols', () => assert.equal(load().slugify('Café & Crème Brûlée!'), 'cafe-creme-brulee'));
test('extra spaces', () => assert.equal(load().slugify('  Hello   World  '), 'hello-world'));
test('numbers stay', () => assert.equal(load().slugify('Top 10 Tips (2025)'), 'top-10-tips-2025'));
test('already clean', () => assert.equal(load().slugify('simple'), 'simple'));
test('still exported with require', () => assert.equal(typeof load().slugify, 'function'));
