import { test, imp, assert } from '../../lib/kit.mjs';
const setup = async () => { const { Bank } = await imp('bank.js'); const b = new Bank(); b.open('a', 100); b.open('b', 20); assert.equal(typeof b.transfer, 'function', 'no transfer method'); return b; };
test('transfer moves money', async () => { const b = await setup(); b.transfer('a', 'b', 30); assert.equal(b.balance('a'), 70); assert.equal(b.balance('b'), 50); });
test('not enough money throws, nothing changes', async () => { const b = await setup(); assert.throws(() => b.transfer('b', 'a', 21)); assert.equal(b.balance('a'), 100); assert.equal(b.balance('b'), 20); });
test('unknown account throws, nothing changes', async () => { const b = await setup(); assert.throws(() => b.transfer('a', 'zz', 10)); assert.equal(b.balance('a'), 100); assert.throws(() => b.transfer('zz', 'a', 10)); assert.equal(b.balance('a'), 100); });
test('zero or negative throws', async () => { const b = await setup(); assert.throws(() => b.transfer('a', 'b', 0)); assert.throws(() => b.transfer('a', 'b', -5)); assert.equal(b.balance('a'), 100); assert.equal(b.balance('b'), 20); });
test('history records the transfer', async () => { const b = await setup(); b.transfer('a', 'b', 5); assert.deepEqual(b.history.at(-1), { type: 'transfer', from: 'a', to: 'b', amount: 5 }); });
test('failed transfer adds no history', async () => { const b = await setup(); const n = b.history.length; try { b.transfer('b', 'a', 999); } catch {} assert.equal(b.history.length, n); });
test('deposit still works', async () => { const b = await setup(); b.deposit('b', 5); assert.equal(b.balance('b'), 25); });
