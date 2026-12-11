import { test, imp, html, hasId, assert } from '../../lib/kit.mjs';
const keep = (a) => a; // no shuffle: cards are [A, B, A, B]
const G = async (s = ['A', 'B']) => { const m = await imp('memory.js'); return { m, g: m.createGame(s, keep) }; };
const flip = (g, i) => (typeof g.flip === 'function' ? g.flip(i) : null);
test('page has cards, moves and new game', () => { const h = html('index.html'); return (hasId(h, 'cards') && hasId(h, 'moves') && hasId(h, 'new') && /memory\.js/.test(h)) || 'index.html is missing #cards, #moves, #new or memory.js'; });
test('pairs of cards, face down', async () => { const { g } = await G(['A', 'B', 'C']); assert.equal(g.cards.length, 6); assert.equal(g.moves, 0); assert.deepEqual(g.cards.map((c) => c.symbol).sort(), ['A', 'A', 'B', 'B', 'C', 'C']); assert.ok(g.cards.every((c) => !c.faceUp && !c.matched)); });
test('shuffle function is used', async () => { const m = await imp('memory.js'); const g = m.createGame(['A', 'B'], (a) => [...a].reverse()); assert.deepEqual(g.cards.map((c) => c.symbol), ['B', 'A', 'B', 'A']); });
test('first then match', async () => { const { g } = await G(); assert.equal(flip(g, 0), 'first'); assert.equal(flip(g, 2), 'match'); assert.ok(g.cards[0].matched && g.cards[2].matched); assert.equal(g.moves, 1); });
test('miss turns back on next flip', async () => { const { g } = await G(); flip(g, 0); assert.equal(flip(g, 1), 'miss'); assert.ok(g.cards[0].faceUp && g.cards[1].faceUp); assert.equal(flip(g, 2), 'first'); assert.ok(!g.cards[0].faceUp && !g.cards[1].faceUp && g.cards[2].faceUp); assert.equal(g.moves, 1); });
test('ignored flips', async () => { const { g } = await G(); flip(g, 0); assert.equal(flip(g, 0), 'ignored'); assert.equal(flip(g, 99), 'ignored'); flip(g, 2); assert.equal(flip(g, 0), 'ignored'); assert.equal(g.moves, 1); });
test('winning', async () => { const { m, g } = await G(); assert.equal(m.isWon(g), false); flip(g, 0); flip(g, 2); flip(g, 1); flip(g, 3); assert.equal(m.isWon(g), true); assert.equal(g.moves, 2); });
