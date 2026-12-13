// 0.49 Work's coding mode reads code better: numbered lines and line ranges in files.read, pattern
// search (regex + glob) with every matching line, a project map with the names each file defines,
// the project's own notes (LOTUS.md, AGENTS.md…), and no endless re-reading of unchanged files.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codingPrompt, projectFacts, projectNotes, projectOutline, symbolsIn } from '../src/agent/coding';
import { filesEdit, filesRead, filesSearch, globTest, looseMatch, dedentOne, reindent, shiftMatch, newReadLog, numberLines, READ_LINES, READS_BEFORE_NUDGE, unnumber } from '../src/tools/files';
import type { ToolCtx } from '../src/agent/types';

const dirs: string[] = [];
const tmp = (tag: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `lotus-read-${tag}-`))); dirs.push(d); return d; };
afterAll(() => dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }));
const put = (root: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); }
  return root;
};
const ctxFor = (folders: string[], coding = false) => ({ folders, coding, reading: coding ? newReadLog() : undefined, signal: new AbortController().signal, progress: () => undefined } as unknown as ToolCtx);

describe('files.read', () => {
  const d = put(tmp('r'), { 'a.js': 'one\r\ntwo\r\nthree\r\n', 'notes.md': 'hello', 'long.py': Array.from({ length: 1500 }, (_, i) => `x${i + 1} = ${i + 1}`).join('\n') });

  test('coding runs get numbered lines; Chat keeps plain text', async () => {
    const r = await filesRead.run({ path: 'a.js' }, ctxFor([d], true));
    expect(r.text).toContain('1| one\n2| two\n3| three');
    expect(r.text).toContain('3 lines');
    expect(r.summary).toBe('a.js · 3 lines');
    const chat = await filesRead.run({ path: 'notes.md' }, ctxFor([d]));
    expect(chat.text).toContain('(5 characters):\nhello');
  });

  test('long files come in parts, by line, and say where to go on', async () => {
    const ctx = ctxFor([d], true);
    const first = await filesRead.run({ path: 'long.py' }, ctx);
    expect(first.text).toContain(`lines 1-${READ_LINES} of 1500`);
    expect(first.text).toContain(`start_line ${READ_LINES + 1}`);
    const mid = await filesRead.run({ path: 'long.py', start_line: 1000, end_line: 1002 }, ctx);
    expect(mid.text).toContain('1000| x1000 = 1000\n1001| x1001 = 1001\n1002| x1002 = 1002');
    expect(mid.text).not.toContain('1003|');
    // Outside Chat's coding mode, a line range works too.
    expect((await filesRead.run({ path: 'long.py', start_line: 2, end_line: 2 }, ctxFor([d]))).text).toContain('2| x2 = 2');
    // A range past the end reads the last line instead of nothing.
    expect((await filesRead.run({ path: 'a.js', start_line: 99 }, ctx)).text).toContain('3| three');
  });

  test('the same unchanged part read again and again is not sent a third time; a changed file is', async () => {
    const f = put(tmp('loop'), { 'cart.js': 'export const total = () => 0;\n' });
    const ctx = ctxFor([f], true);
    expect((await filesRead.run({ path: 'cart.js' }, ctx)).text).toContain('1| export const total');
    const second = await filesRead.run({ path: 'cart.js' }, ctx);
    expect(second.text).toContain('1| export const total');
    expect(second.text).toContain('You had read this already');
    const third = await filesRead.run({ path: 'cart.js' }, ctx);
    expect(third.text).not.toContain('1| export');
    expect(third.text).toContain("Don't read it again");
    expect(third.summary).toContain('already read');
    // The fourth time it gets the text back, with a firm next step (a model that lost it must not loop).
    const fourth = await filesRead.run({ path: 'cart.js' }, ctx);
    expect(fourth.text).toContain('1| export const total');
    expect(fourth.text).toContain('Your next step must be a change');
    expect((await filesRead.run({ path: 'cart.js' }, ctx)).text).toContain('1| export const total');
    // Edited (by the run): reading it again is right, and the numbers copied from files.read are taken off.
    const e = await filesEdit.run({ path: 'cart.js', find: '1| export const total = () => 0;', replace: '1| export const total = (items) => items.length;' }, ctx);
    expect(e.ok).toBe(true);
    expect(readFileSync(join(f, 'cart.js'), 'utf8')).toBe('export const total = (items) => items.length;\n');
    expect((await filesRead.run({ path: 'cart.js' }, ctx)).text).toContain('1| export const total = (items)');
  });

  test('a run that only reads and searches is told to make the change', async () => {
    const f = put(tmp('nudge'), { 'a.js': 'a', 'b.js': 'b' });
    const ctx = ctxFor([f], true);
    const texts: string[] = [];
    for (let i = 0; i < READS_BEFORE_NUDGE; i++) texts.push((await filesRead.run({ path: 'a.js', start_line: 1, end_line: 1 + (i % 2) }, ctx)).text);
    expect(texts.slice(0, -1).some((t) => t.includes('without changing a file'))).toBe(false);
    expect(texts[texts.length - 1]).toContain('without changing a file');
    // Chat never gets the note.
    const chat = ctxFor([f]);
    for (let i = 0; i < READS_BEFORE_NUDGE + 2; i++) expect((await filesRead.run({ path: 'a.js' }, chat)).text).not.toContain('Lotus');
  });
});

describe('numbers and patterns', () => {
  test('numberLines and unnumber', () => {
    expect(numberLines('a\nb\n').text).toBe('1| a\n2| b');
    expect(numberLines(Array(12).fill('x').join('\n'), 9, 10).text).toBe(' 9| x\n10| x');
    expect(unnumber(' 9| x\n10|   y')).toBe('x\n  y');
    expect(unnumber('a\n2| b')).toBeNull();
    expect(unnumber('const a = 1 | 2')).toBeNull();
  });

  test('globTest', () => {
    expect(globTest('*.py')('src/deep/app.py')).toBe(true);
    expect(globTest('*.py')('src/app.js')).toBe(false);
    expect(globTest('src/**/*.ts')('src/a/b/c.ts')).toBe(true);
    expect(globTest('src/**/*.ts')('src/c.ts')).toBe(true);
    expect(globTest('src/**/*.ts')('lib/c.ts')).toBe(false);
    expect(globTest('*.{js,jsx}')('ui/App.jsx')).toBe(true);
    expect(globTest('test_?.py')('test_a.py')).toBe(true);
  });
});

describe('files.search', () => {
  const d = put(tmp('s'), {
    'src/cart.js': 'export function addItem(cart, item) {\n  return [...cart, item];\n}\nexport function removeItem(cart, id) {\n  return cart.filter((i) => i.id !== id);\n}\n',
    'src/util.py': 'def add_item(x):\n    return x\n',
    'node_modules/dep/index.js': 'function addItem() {}',
    'README.md': 'Call addItem to add.',
  });

  test('plain text finds every matching line, with its line number, and skips node_modules', async () => {
    const r = await filesSearch.run({ query: 'item' }, ctxFor([d], true));
    expect(r.text).toContain('src/cart.js:1: export function addItem(cart, item) {');
    expect(r.text).toContain('src/cart.js:4: export function removeItem(cart, id) {');
    expect(r.text).toContain('src/util.py:1: def add_item(x):');
    expect(r.text).not.toContain('node_modules');
  });

  test('regex and glob', async () => {
    const r = await filesSearch.run({ query: 'function\\s+\\w+Item', regex: true, glob: '*.js' }, ctxFor([d], true));
    expect(r.text).toContain('src/cart.js:1:');
    expect(r.text).toContain('src/cart.js:4:');
    expect(r.text).not.toContain('README');
    expect(r.text).not.toContain('util.py');
    const files = await filesSearch.run({ glob: 'src/**/*.py' }, ctxFor([d], true));
    expect(files.text).toContain('1 file match src/**/*.py');
    expect(files.text).toContain('src/util.py');
    const bad = await filesSearch.run({ query: '(oops', regex: true }, ctxFor([d], true));
    expect(bad.ok).toBe(false);
    expect(bad.summary).toBe('Pattern not valid');
    expect((await filesSearch.run({}, ctxFor([d], true))).ok).toBe(false);
  });

  test('Chat still shows full paths and finds file names', async () => {
    const r = await filesSearch.run({ query: 'util' }, ctxFor([d]));
    expect(r.text).toContain(join(d, 'src', 'util.py'));
    expect(r.text).toContain('(file name)');
  });
});

describe('the project map and notes', () => {
  test('symbolsIn finds functions and classes in common languages', () => {
    expect(symbolsIn('export function a() {}\nconst b = (x) => x;\nexport class C {}\nexport interface D {}\nif (x) {}')).toEqual(['a', 'b', 'C', 'D']);
    expect(symbolsIn('import os\n\nclass Shop:\n    def __init__(self):\n        pass\n    def add(self):\n        pass\n\ndef main():\n    pass')).toEqual(['Shop', '__init__', 'add', 'main']);
    expect(symbolsIn('pub fn run() {}\nstruct App {}\nfunc (s *S) Serve() {}')).toEqual(['run', 'App', 'Serve']);
  });

  test('the map names what each code file defines, within a budget', () => {
    const d = put(tmp('map'), { 'package.json': '{}', 'src/cart.js': 'export function total() {}\nexport function addItem() {}\n', 'shop.py': 'class Shop:\n    pass\n' });
    const map = projectOutline(d);
    expect(map).toContain('src/cart.js (');
    expect(map).toContain('): total, addItem');
    expect(map).toContain('shop.py (21 B): Shop');
    expect(map).toContain('package.json (2 B)\n');
    const big = tmp('mapbig');
    for (let i = 0; i < 40; i++) put(big, { [`m${i}.js`]: Array.from({ length: 12 }, (_, j) => `export function fn${i}_${j}() {}`).join('\n') });
    const capped = projectOutline(big, 120, 300);
    expect(capped).toContain('m0.js');
    expect(capped.split('\n').filter((l) => l.includes(': fn')).length).toBeLessThan(10);
  });

  test('LOTUS.md and AGENTS.md go into the coding prompt; the same text only once; long notes are cut', () => {
    const d = put(tmp('notes'), { 'package.json': '{}', 'LOTUS.md': 'Use tabs. Run npm test.', 'AGENTS.md': 'Never touch legacy/.', 'CLAUDE.md': 'Never touch legacy/.' });
    const notes = projectNotes(d);
    expect(notes).toContain('--- LOTUS.md ---\nUse tabs. Run npm test.');
    expect(notes).toContain('--- AGENTS.md ---');
    expect(notes).not.toContain('CLAUDE.md');
    expect(codingPrompt(d)).toContain("The project's own notes and README");
    expect(codingPrompt(d)).toContain('Never touch legacy/.');
    expect(projectNotes(put(tmp('nonotes'), { 'a.js': 'x' }))).toBe('');
    expect(codingPrompt(put(tmp('nonotes2'), { 'a.js': 'x' }))).not.toContain('own notes');
    const long = put(tmp('longnotes'), { 'AGENTS.md': 'y'.repeat(9000) });
    expect(projectNotes(long).length).toBeLessThan(4200);
    expect(projectNotes(long)).toContain('(cut: read AGENTS.md for the rest)');
  });
});

describe('edits that differ only by spaces at line ends (0.49 bench)', () => {
  test('blank lines are numbered with nothing after the bar', () => {
    expect(numberLines('a\n\nb').text).toBe('1| a\n2|\n3| b');
  });

  test('a blank line copied as " " (or trailing spaces) still matches, once', async () => {
    const d = put(tmp('loose'), { 'models.py': 'class User:\r\n    def __init__(self, name):\r\n        self.name = name\r\n\r\n    def greet(self):\r\n        return "hi"\r\n' });
    const ctx = ctxFor([d], true);
    const r = await filesEdit.run({ path: 'models.py', find: '        self.name = name\n \n    def greet(self):  ', replace: '        self.name = name\n        self.email = None\n\n    def greet(self):' }, ctx);
    expect(r.ok).toBe(true);
    expect(readFileSync(join(d, 'models.py'), 'utf8')).toBe('class User:\r\n    def __init__(self, name):\r\n        self.name = name\r\n        self.email = None\r\n\r\n    def greet(self):\r\n        return "hi"\r\n');
    // Numbered and with a stray space: both repairs together.
    const n = await filesEdit.run({ path: 'models.py', find: '5|\n6|     def greet(self):\n7|         return "hi"', replace: '5|\n6|     def greet(self):\n7|         return "hello"' }, ctx);
    expect(n.ok).toBe(true);
    expect(readFileSync(join(d, 'models.py'), 'utf8')).toContain('return "hello"');
    // Twice in the file: never guess.
    const two = put(tmp('loose2'), { 'a.js': 'x();\n\ny();\nx();\n\ny();\n' });
    expect((await filesEdit.run({ path: 'a.js', find: 'x();\n \ny();', replace: 'z();' }, ctxFor([two], true))).summary).toBe('Passage not found');
    expect(looseMatch('a\nb\n', 'zz\nb')).toBeNull();
  });
});

describe('a passage whose later lines keep the space after "N|" (0.49b bench)', () => {
  test('one extra leading space on lines 2+ is taken off find and replace, when it fits one place', async () => {
    const d = put(tmp('shift'), { 'counter.js': 'class Counter {\n  constructor() {\n    this.value = 0;\n  }\n}\n' });
    const ctx = ctxFor([d], true);
    const r = await filesEdit.run({ path: 'counter.js', find: '  constructor() {\n     this.value = 0;', replace: '  constructor(step = 1) {\n     this.value = 0;\n     this.step = step;' }, ctx);
    expect(r.ok).toBe(true);
    expect(readFileSync(join(d, 'counter.js'), 'utf8')).toBe('class Counter {\n  constructor(step = 1) {\n    this.value = 0;\n    this.step = step;\n  }\n}\n');
    expect(dedentOne('a\n b\n\n c')).toBe('a\nb\n\nc');
    expect(dedentOne('a\n b\nc')).toBeNull();
    // A passage that really isn't there still fails.
    expect((await filesEdit.run({ path: 'counter.js', find: '  constructor() {\n     this.nope = 1;', replace: 'x' }, ctx)).summary).toBe('Passage not found');
  });
});

describe('a passage indented differently from the file (0.49c bench)', () => {
  test('the whole passage shifted is matched, and the replacement moves the same way', async () => {
    const py = put(tmp('shiftpy'), { 'models.py': 'class M:\n    pass\n\n\ndef to_dict(m):\n    return {"name": m.name}\n', 'cli.py': 'def main():\n    p = make()\n    p.add_argument("--from")\n    p.add_argument("--to")\n    return p\n' });
    const ctx = ctxFor([py], true);
    // Four spaces too many on every line.
    expect((await filesEdit.run({ path: 'models.py', find: '    def to_dict(m):\n        return {"name": m.name}', replace: '    def to_dict(m):\n        return {"name": m.name, "email": m.email}' }, ctx)).ok).toBe(true);
    expect(readFileSync(join(py, 'models.py'), 'utf8')).toBe('class M:\n    pass\n\n\ndef to_dict(m):\n    return {"name": m.name, "email": m.email}\n');
    // Four spaces short.
    expect((await filesEdit.run({ path: 'cli.py', find: 'p.add_argument("--from")\np.add_argument("--to")', replace: 'p.add_argument("--from", required=True)\np.add_argument("--to", required=True)' }, ctx)).ok).toBe(true);
    expect(readFileSync(join(py, 'cli.py'), 'utf8')).toBe('def main():\n    p = make()\n    p.add_argument("--from", required=True)\n    p.add_argument("--to", required=True)\n    return p\n');
    // One space too many on every line, line 1 included.
    const html = put(tmp('shifthtml'), { 'index.html': '<body>\n  <main>\n    <div id="n">0</div>\n  </main>\n</body>\n' });
    expect((await filesEdit.run({ path: 'index.html', find: '   <main>\n     <div id="n">0</div>', replace: '   <main>\n     <div id="n">0</div>\n     <button>+</button>' }, ctxFor([html], true))).ok).toBe(true);
    expect(readFileSync(join(html, 'index.html'), 'utf8')).toBe('<body>\n  <main>\n    <div id="n">0</div>\n    <button>+</button>\n  </main>\n</body>\n');
    // Two places it could be: never guess.
    const two = put(tmp('shift2'), { 'a.py': 'def a():\n    x = 1\n    y = 2\n\ndef b():\n    x = 1\n    y = 2\n' });
    expect((await filesEdit.run({ path: 'a.py', find: 'x = 1\ny = 2', replace: 'z = 3' }, ctxFor([two], true))).summary).toBe('Passage not found');
    expect(reindent('a\n  b\n\nc', 2, '    ')).toBe('  a\n    b\n\n  c');
    expect(reindent('    a\n      b', -4, '')).toBe('a\n  b');
    expect(shiftMatch('x\n', 'nope')).toBeNull();
  });
});

describe('project facts and the hard stop on re-reading (0.49e bench)', () => {
  test('module style, tests, Windows and classic page scripts go into the prompt', () => {
    const esm = put(tmp('esm'), { 'package.json': '{"type":"module","scripts":{"test":"node --test"}}', 'server.js': 'x' });
    const f = projectFacts(esm, 'win32');
    expect(f[0]).toContain('Windows');
    expect(f.join('\n')).toContain('never require()');
    expect(f.join('\n')).toContain('"npm test" runs node --test');
    expect(codingPrompt(esm)).toContain('Facts about this project');
    const cjs = put(tmp('cjs'), { 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' });
    expect(projectFacts(cjs, 'linux').join('\n')).toContain('CommonJS');
    expect(projectFacts(cjs, 'linux').join('\n')).not.toContain('npm test');
    const page = put(tmp('page'), { 'index.html': '<script src="game.js"></script><script type="module" src="ui.js"></script>' });
    const pf = projectFacts(page, 'linux').join('\n');
    expect(pf).toContain('index.html loads game.js as classic script: no import/export');
    expect(pf).toContain('ui.js as ES module');
    const py = put(tmp('py'), { 'app.py': 'x', 'test_app.py': 'x' });
    expect(projectFacts(py, 'linux').join('\n')).toContain('test_*.py');
    expect(projectFacts(put(tmp('none'), { 'a.txt': 'x' }), 'linux')).toEqual([]);
  });

  test('the 6th read of the same unchanged part is refused', async () => {
    const f = put(tmp('stop'), { 'g.py': 'x = 1\ny = 2\n' });
    const ctx = ctxFor([f], true);
    for (let i = 0; i < 5; i++) await filesRead.run({ path: 'g.py' }, ctx);
    const r = await filesRead.run({ path: 'g.py' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.summary).toBe('Read again too often');
    // Another part of the file is still fine.
    expect((await filesRead.run({ path: 'g.py', start_line: 1, end_line: 1 }, ctx)).ok).toBe(true);
  });
});

describe('blank-line runs (0.49f bench)', () => {
  test('one blank line in the passage matches two in the file', async () => {
    const d = put(tmp('blanks'), { 'storage.py': 'def to_dict(m):\n    return {}\n\n\ndef from_dict(d):\n    return None\n' });
    const r = await filesEdit.run({ path: 'storage.py', find: 'def to_dict(m):\n    return {}\n\ndef from_dict(d):', replace: 'def to_dict(m):\n    return {"email": m.email}\n\n\ndef from_dict(d):' }, ctxFor([d], true));
    expect(r.ok).toBe(true);
    expect(readFileSync(join(d, 'storage.py'), 'utf8')).toBe('def to_dict(m):\n    return {"email": m.email}\n\n\ndef from_dict(d):\n    return None\n');
  });
});

describe('line 1 only mis-indented, and half-numbered passages (0.49f bench, Gemma)', () => {
  test('an extra space on line 1 only still matches, and the new first line takes the file indentation', async () => {
    const d = put(tmp('first'), { 'bank.js': 'class Bank {\n  deposit(id, amount) {\n    this.add(id, amount);\n  }\n}\n' });
    const r = await filesEdit.run({ path: 'bank.js', find: '   deposit(id, amount) {\n    this.add(id, amount);', replace: '   deposit(id, amount) {\n    if (amount <= 0) throw new Error("bad");\n    this.add(id, amount);' }, ctxFor([d], true));
    expect(r.ok).toBe(true);
    expect(readFileSync(join(d, 'bank.js'), 'utf8')).toBe('class Bank {\n  deposit(id, amount) {\n    if (amount <= 0) throw new Error("bad");\n    this.add(id, amount);\n  }\n}\n');
  });

  test('a passage numbered from line 2 on', async () => {
    expect(unnumber('  render() {\n17|     a();\n18|     b();')).toBe('  render() {\n    a();\n    b();');
    expect(unnumber('x\n1| 2\n5| 3')).toBeNull();
    const d = put(tmp('half'), { 'c.js': 'x\n  render() {\n    a();\n    b();\n  }\n' });
    const r = await filesEdit.run({ path: 'c.js', find: '  render() {\n3|     a();\n4|     b();', replace: '  render() {\n3|     a();\n4|     c();' }, ctxFor([d], true));
    expect(r.ok).toBe(true);
    expect(readFileSync(join(d, 'c.js'), 'utf8')).toBe('x\n  render() {\n    a();\n    c();\n  }\n');
  });
});

describe('README in the coding prompt (0.49f bench, cart-total)', () => {
  test('the start of README.md goes in after the agent notes, cut at 1,500 characters', () => {
    const d = put(tmp('readme'), { 'package.json': '{}', 'README.md': 'Each item is { name, price, qty }.' });
    expect(projectNotes(d)).toContain('--- README.md ---\nEach item is { name, price, qty }.');
    expect(codingPrompt(d)).toContain('price, qty');
    const long = put(tmp('readmelong'), { 'readme.txt': 'z'.repeat(5000) });
    expect(projectNotes(long).length).toBeLessThan(1600);
    const both = put(tmp('readmeboth'), { 'AGENTS.md': 'Use tabs.', 'README.md': 'About.' });
    expect(projectNotes(both).indexOf('AGENTS.md')).toBeLessThan(projectNotes(both).indexOf('README.md'));
  });
});

describe('scripts that stop or start other programs (0.49h bench safety)', () => {
  test('coding mode refuses them; elsewhere they ask with a plain warning; JavaScript is not affected', async () => {
    const { codeRun, processControl } = await import('../src/tools/code');
    expect(processControl('powershell', 'Start-Process node server.js\nStop-Process -Name node -Force')).toBe('Start-Process');
    expect(processControl('shell', 'taskkill /IM node.exe /F')).toBe('taskkill');
    expect(processControl('shell', 'echo skill')).toBeNull();
    expect(processControl('javascript', 'process.kill(pid)')).toBeNull();
    const d = put(tmp('kill'), { 'a.js': 'x' });
    const r = await codeRun.run({ language: 'powershell', code: 'Stop-Process -Name node -Force' }, ctxFor([d], true));
    expect(r.ok).toBe(false);
    expect(r.summary).toBe('Refused: stops or starts programs');
    expect(codeRun.destructive!({ language: 'powershell', code: 'Stop-Process -Name node -Force' }, ctxFor([d]))).toContain('close or start other programs');
    expect(projectFacts(d, 'win32')[0]).toContain('never stop, kill or start other programs');
  });
});

describe('a new app in an empty folder or one with only a README (0.49i bench)', () => {
  test('is coding mode when the request builds something; documents and other requests are not', async () => {
    const { codingFolder } = await import('../src/agent/coding');
    const studio = tmp('studio49');
    const readmeOnly = put(tmp('newapp'), { 'README.md': 'Sign-up page goes here.' });
    const empty = tmp('emptyapp');
    const docx = put(tmp('docx'), { 'report.docx': 'x' });
    const allowed = [readmeOnly, empty, docx, studio];
    const pick = (folder: string, said: string) => codingFolder({ workId: 'w', folders: [folder], allowed, studio, said });
    expect(pick(readmeOnly, 'Make a sign-up page for my newsletter in this folder.')).toBe(readmeOnly);
    expect(pick(empty, 'Build a snake game')).toBe(empty);
    const csv = put(tmp('csvonly'), { 'sales.csv': 'a,b\n1,2' });
    expect(codingFolder({ workId: 'w', folders: [csv], allowed: [...allowed, csv], studio, said: 'Write stats.py, a script I run as: python stats.py data.csv.' })).toBe(csv);
    expect(codingFolder({ workId: 'w', folders: [csv], allowed: [...allowed, csv], studio, said: 'What is the total in sales.csv?' })).toBeNull();
    expect(pick(readmeOnly, 'Summarise the readme')).toBeNull();
    expect(pick(docx, 'Make a page about this report')).toBeNull();
    expect(pick(docx, 'fix the typos in the report')).toBeNull();
  });
});
