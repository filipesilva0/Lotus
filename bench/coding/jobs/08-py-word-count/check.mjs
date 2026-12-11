import { test, py, assert } from '../../lib/kit.mjs';
const run = (t, n = 3) => py(`import words, json; print(json.dumps(words.top_words(${JSON.stringify(t)}, ${n})))`).trim();
test('case is ignored', () => assert.equal(run('The cat. the dog. THE end', 1), '[["the", 3]]'));
test('punctuation is ignored', () => assert.equal(run('lotus, lotus! lotus? flower', 2), '[["lotus", 3], ["flower", 1]]'));
test("apostrophes stay inside words", () => assert.equal(run("don't stop, don't", 1), '[["don\'t", 2]]'));
test('ties in alphabetical order', () => assert.equal(run('b a c b a c d', 3), '[["a", 2], ["b", 2], ["c", 2]]'));
test('count_words works', () => assert.equal(py('import words; print(words.count_words("Hi, hi")["hi"])').trim(), '2'));
