import { test, py, sh, assert } from '../../lib/kit.mjs';
const cli = (...a) => sh('python', ['convert.py', ...a]);
test('c to f on the command line', () => { const r = cli('100', '--from', 'c', '--to', 'f'); assert.equal(r.out.trim(), '212.0'); });
test('c to k', () => { const r = cli('25', '--from', 'c', '--to', 'k'); assert.equal(r.out.trim(), '298.15'); });
test('k to f', () => { const r = cli('0', '--from', 'k', '--to', 'f'); assert.equal(r.out.trim(), '-459.67'); });
test('f to k', () => { const r = cli('32', '--from', 'f', '--to', 'k'); assert.equal(r.out.trim(), '273.15'); });
test('below absolute zero is an error', () => { const r = cli('-300', '--from', 'c', '--to', 'k'); assert.equal(r.code, 1); assert.match((r.out + r.err).trim(), /^Error:/m); });
test('convert() still importable', () => assert.equal(py('from convert import convert; print(convert(212, "f", "c"), convert(300, "k", "c"))').trim(), '100.0 26.85'));
