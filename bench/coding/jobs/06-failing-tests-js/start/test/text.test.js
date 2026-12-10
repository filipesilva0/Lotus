import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capitalize, titleCase, truncate, countWords } from '../src/text.js';

test('capitalize', () => assert.equal(capitalize('lotus'), 'Lotus'));
test('titleCase lowercases the rest', () => assert.equal(titleCase('hELLO wORLD'), 'Hello World'));
test('truncate keeps short text', () => assert.equal(truncate('abc', 3), 'abc'));
test('truncate cuts long text to max including the dots', () => assert.equal(truncate('abcdefghij', 8), 'abcde...'));
test('countWords ignores extra spaces', () => assert.equal(countWords('  one  two three '), 3));
test('countWords of empty text is 0', () => assert.equal(countWords('   '), 0));
