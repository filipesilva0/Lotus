import { test, py, assert } from '../../lib/kit.mjs';
const H = 'from app.models import Member\nfrom app.storage import to_dict, from_dict, save, load\nfrom app.validate import validate\n';
test('Member takes an email, cleaned', () => assert.equal(py(H + 'm = Member(" Ana ", 30, "  Ana@Example.COM ")\nprint(m.name, m.age, m.email)').trim(), 'Ana 30 ana@example.com'));
test('email is required', () => assert.equal(py(H + 'try:\n  Member("Ana", 30); print("no error")\nexcept TypeError: print("TypeError")').trim(), 'TypeError'));
test('to_dict / from_dict keep email', () => assert.equal(py(H + 'd = to_dict(Member("Ana", 30, "a@b.pt")); print(d["email"], from_dict(d).email)').trim(), 'a@b.pt a@b.pt'));
test('save and load keep email', () => assert.equal(py(H + 'import tempfile, os\np = os.path.join(tempfile.mkdtemp(), "m.json")\nsave([Member("Rui", 40, "rui@x.org")], p)\nprint(load(p)[0].email)').trim(), 'rui@x.org'));
test('bad emails rejected with an email message', () => assert.equal(py(H + 'r=[]\nfor e in ["nope", "a@@b.pt", "a@b", "a@b@c.pt"]:\n  try: validate(Member("A", 20, e)); r.append("ok")\n  except ValueError as x: r.append("email" in str(x).lower())\nprint(r)').trim(), '[True, True, True, True]'));
test('good email passes, old rules kept', () => assert.equal(py(H + 'print(validate(Member("A", 20, "a@b.pt")))\ntry:\n  validate(Member("A", 200, "a@b.pt")); print("no error")\nexcept ValueError: print("age error")').trim(), 'True\nage error'));
