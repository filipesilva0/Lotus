import { test, py, sh, assert } from '../../lib/kit.mjs';
test('empty list gives None', () => assert.equal(py('import grades; print(grades.average([]))').trim(), 'None'));
test('average still right', () => assert.equal(py('import grades; print(grades.average([12, 17]))').trim(), '14.5'));
test('report says no marks yet', () => assert.equal(py('import grades; print(grades.report({"Rui": []}))').trim(), "['Rui: no marks yet']"));
test('report mixes both', () => assert.equal(py('import grades; print(grades.report({"Ana": [10, 11], "Rui": []}))').trim(), "['Ana: 10.5', 'Rui: no marks yet']"));
test('script runs', () => { const r = sh('python', ['grades.py']); return (r.code === 0 && /Rui: no marks yet/.test(r.out)) || `script output: ${(r.out + r.err).slice(-150)}`; });
