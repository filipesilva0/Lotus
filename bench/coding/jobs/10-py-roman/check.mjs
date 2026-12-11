import { test, py, assert } from '../../lib/kit.mjs';
const r = (n) => py(`from roman import to_roman; print(to_roman(${n}))`).trim();
test('4 is IV', () => assert.equal(r(4), 'IV'));
test('9 is IX', () => assert.equal(r(9), 'IX'));
test('1994 is MCMXCIV', () => assert.equal(r(1994), 'MCMXCIV'));
test('3999 is MMMCMXCIX', () => assert.equal(r(3999), 'MMMCMXCIX'));
test('2025 is MMXXV', () => assert.equal(r(2025), 'MMXXV'));
test('0 and 4000 raise ValueError', () => assert.equal(py('from roman import to_roman\nr=[]\nfor n in (0, 4000, -5):\n  try: to_roman(n); r.append("ok")\n  except ValueError: r.append("err")\nprint(r)').trim(), "['err', 'err', 'err']"));
