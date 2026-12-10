import { test, imp, read, project, assert } from '../../lib/kit.mjs';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
test('config.js exports 0.23', async () => assert.equal((await imp('config.js')).TAX_RATE, 0.23));
test('withTax uses 23%', async () => assert.equal((await imp('prices.js')).withTax(100), 123));
test('invoice uses 23%', async () => assert.deepEqual((await imp('invoice.js')).invoiceLines([{ name: 'a', price: 10, qty: 2 }]), [{ name: 'a', net: 20, tax: 4.6, total: 24.6 }]));
test('receipt says 23%', async () => { const t = (await imp('receipt.js')).receiptText([{ name: 'a', price: 10, qty: 1 }]); assert.match(t, /Tax rate: 23%/); assert.match(t, /Total: 12\.30/); });
test('no 0.2 or 0.23 typed outside config.js', () => { const bad = ['prices.js', 'invoice.js', 'receipt.js'].filter((f) => /0?\.23?\b|\b20\s*%|\b23\s*%/.test((read(f) ?? '').replace(/\/\/.*$/gm, ''))); return !bad.length || `rate still typed in ${bad.join(', ')}`; });
test('changing config.js changes everything', async () => {
  const d = mkdtempSync(join(tmpdir(), 'tax-')); cpSync(project, d, { recursive: true });
  try {
    const cfg = join(d, 'config.js'); writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/0\.23/, '0.5'));
    const p = await import(pathToFileURL(join(d, 'prices.js')).href); const r = await import(pathToFileURL(join(d, 'receipt.js')).href);
    assert.equal(p.withTax(10), 15); assert.match(r.receiptText([{ name: 'a', price: 10, qty: 1 }]), /Total: 15\.00/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
