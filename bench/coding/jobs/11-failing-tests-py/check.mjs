import { test, py, sh, read, assert } from '../../lib/kit.mjs';
test('python -m unittest passes', () => { const r = sh('python', ['-m', 'unittest']); return r.code === 0 || `still failing: ${r.err.split('\n').filter((l) => /^(FAIL|ERROR):/.test(l)).join('; ').slice(0, 200)}`; });
test('the tests were not weakened', () => { const t = read('tests/test_money.py') ?? ''; return (t.includes('[334, 333, 333]') && t.includes('"-€0.05"') && t.includes('123450') && (t.match(/def test_/g) ?? []).length === 7) || 'test file was changed'; });
test('to_cents 19.99', () => assert.equal(py('from money import to_cents; print(to_cents("19.99"))').trim(), '1999'));
test('format 5 cents', () => assert.equal(py('from money import format_eur; print(format_eur(5))').trim(), '€0.05'));
test('split 10 cents in 4', () => assert.equal(py('from money import split_bill; print(split_bill(10, 4))').trim(), '[3, 3, 2, 2]'));
