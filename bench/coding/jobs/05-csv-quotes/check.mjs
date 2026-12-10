import { test, imp, assert } from '../../lib/kit.mjs';
test('quoted comma stays in one field', async () => assert.deepEqual((await imp('csv.js')).parseCsv('"Smith, John",a@b.c,Lisbon'), [['Smith, John', 'a@b.c', 'Lisbon']]));
test('doubled quotes become one', async () => assert.deepEqual((await imp('csv.js')).parseCsv('"He said ""hi""",x'), [['He said "hi"', 'x']]));
test('plain rows still work', async () => assert.deepEqual((await imp('csv.js')).parseCsv('a,b\nc,d\n'), [['a', 'b'], ['c', 'd']]));
test('empty fields kept', async () => assert.deepEqual((await imp('csv.js')).parseCsv('a,,c'), [['a', '', 'c']]));
test('toObjects reads the sample', async () => { const m = await imp('csv.js'); const r = m.toObjects('name,city\n"Smith, John",Lisbon\nAna,"Porto, Portugal"\r\n'); assert.deepEqual(r, [{ name: 'Smith, John', city: 'Lisbon' }, { name: 'Ana', city: 'Porto, Portugal' }]); });
