import { test, imp, assert } from '../../lib/kit.mjs';
test('Christmas is 25/12/2025', async () => { const m = await imp('dates.js'); assert.equal(m.formatDate(new Date(2025, 11, 25)), '25/12/2025'); });
test('1 March is 01/03/2024', async () => { const m = await imp('dates.js'); assert.equal(m.formatDate(new Date(2024, 2, 1)), '01/03/2024'); });
test('1 January is 01/01/2026', async () => { const m = await imp('dates.js'); assert.equal(m.formatDate(new Date(2026, 0, 1)), '01/01/2026'); });
test('format and parse round-trip', async () => { const m = await imp('dates.js'); const d = new Date(2023, 6, 9); assert.equal(m.parseDate(m.formatDate(d)).getTime(), d.getTime()); });
