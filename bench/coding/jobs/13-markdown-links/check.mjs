import { test, imp, assert } from '../../lib/kit.mjs';
const r = async (s) => (await imp('md.js')).render(s);
test('a link', async () => assert.equal(await r('See [Lotus](https://lotus.app) now'), '<p>See <a href="https://lotus.app">Lotus</a> now</p>'));
test('inline code', async () => assert.equal(await r('Run `x = 1` first'), '<p>Run <code>x = 1</code> first</p>'));
test('no bold inside code', async () => assert.equal(await r('`a**b**c`'), '<p><code>a**b**c</code></p>'));
test('bold link text', async () => assert.equal(await r('[**hi**](https://a.b)'), '<p><a href="https://a.b"><strong>hi</strong></a></p>'));
test('headings still work', async () => assert.equal(await r('## Title *x*'), '<h2>Title <em>x</em></h2>'));
test('html still escaped', async () => assert.equal(await r('a < b & c'), '<p>a &lt; b &amp; c</p>'));
