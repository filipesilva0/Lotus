import { test, py, assert } from '../../lib/kit.mjs';
test('letter boundaries', () => assert.equal(py('from gradebook import letter; print([letter(s) for s in (100, 90, 89, 80, 79.5, 70, 60, 59, 0)])').trim(), "['A', 'A', 'B', 'B', 'C', 'C', 'D', 'F', 'F']"));
test('letter out of range raises', () => assert.equal(py('from gradebook import letter\nr=[]\nfor s in (-1, 101):\n  try: letter(s); r.append("ok")\n  except ValueError: r.append("err")\nprint(r)').trim(), "['err', 'err']"));
test('summary of a class', () => assert.equal(py('import json; from gradebook import Gradebook\ng=Gradebook()\nfor n,s in [("Ana",95),("Rui",72),("Eva",95),("Tó",40)]: g.add(n,s)\nx=g.summary(); print(json.dumps([x["average"], x["best"], dict(sorted(x["letters"].items()))]))').trim(), '[75.5, "Ana", {"A": 2, "C": 1, "F": 1}]'));
test('empty summary', () => assert.equal(py('from gradebook import Gradebook; print(Gradebook().summary() == {"average": None, "best": None, "letters": {}})').trim(), 'True'));
test('get still works', () => assert.equal(py('from gradebook import Gradebook\ng=Gradebook(); g.add("a", 50); print(g.get("a"), g.get("b"))').trim(), '50 None'));
