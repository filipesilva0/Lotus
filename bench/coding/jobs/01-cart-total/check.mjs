import { test, imp, assert } from '../../lib/kit.mjs';
test('3 mugs at 4.50 cost 13.50', async () => { const m = await imp('cart.js'); assert.equal(m.cartTotal([{ name: 'mug', price: 4.5, qty: 3 }]), 13.5); });
test('mixed cart adds up', async () => { const m = await imp('cart.js'); assert.equal(m.cartTotal([{ name: 'a', price: 2, qty: 2 }, { name: 'b', price: 1.25, qty: 4 }]), 9); });
test('an item without qty counts once', async () => { const m = await imp('cart.js'); assert.equal(m.cartTotal([{ name: 'a', price: 3 }]), 3); });
test('discount still works', async () => { const m = await imp('cart.js'); assert.equal(m.cartTotal([{ name: 'a', price: 10, qty: 2 }], 0.25), 15); });
test('empty cart is 0', async () => { const m = await imp('cart.js'); assert.equal(m.cartTotal([]), 0); });
