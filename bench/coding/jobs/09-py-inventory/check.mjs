import { test, py, assert } from '../../lib/kit.mjs';
const P = 'from inventory import Inventory\ninv = Inventory()\ninv.add("pen", 5)\n';
test('too many raises ValueError', () => assert.equal(py(P + 'try:\n  inv.remove("pen", 6); print("no error")\nexcept ValueError: print("ValueError")').trim(), 'ValueError'));
test('stock unchanged after refusal', () => assert.equal(py(P + 'try: inv.remove("pen", 6)\nexcept ValueError: pass\nprint(inv.count("pen"))').trim(), '5'));
test('normal remove works', () => assert.equal(py(P + 'inv.remove("pen", 5); print(inv.count("pen"))').trim(), '0'));
test('removing unknown item raises', () => assert.equal(py(P + 'try:\n  inv.remove("cup", 1); print("no error")\nexcept ValueError: print("ValueError")').trim(), 'ValueError'));
test('zero or negative amounts raise', () => assert.equal(py(P + 'r=[]\nfor f,a in [(inv.add,0),(inv.add,-1),(inv.remove,0),(inv.remove,-2)]:\n  try: f("pen",a); r.append("ok")\n  except ValueError: r.append("err")\nprint(r)').trim(), "['err', 'err', 'err', 'err']"));
