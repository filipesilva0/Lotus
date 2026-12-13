// 0.50 Work's coding mode tests its own code: a terminal in the project folder (project.run, a safe list,
// Windows-aware) and Lotus's own checks (syntax, imports, tests, types, pages in a hidden browser) after
// each change and before "Done".
import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify, cmdQuote, prepare, runCommandLine, splitCommand } from '../src/agent/terminal';
import { checkBrowser, checkPage, couldntRun, jsImportProblems, jsSyntax, namedFiles, pageProblems, ProjectChecks, pyImportProblems, pySyntax, report, styleProblems, testCommands } from '../src/agent/checks';
import { projectRun } from '../src/tools/project';
import { codingPrompt, CODING_ONLY, CODING_TOOLS } from '../src/agent/coding';
import { runAgent, type AgentDeps } from '../src/agent/loop';
import { __clearCapCache, type WireMsg } from '../src/agent/llm';
import { Registry } from '../src/agent/registry';
import { ALL_TOOLS } from '../src/agent/service';
import { parseRules } from '../src/agent/policy';
import { openDb } from '../src/db';
import { findPython } from '../src/sandbox';
import type { AgentEvent, Step, ToolCtx } from '../src/agent/types';
import { fakeOllama, last } from './fakes';

const dirs: string[] = [];
const stops: (() => void)[] = [];
const tmp = (tag: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `lotus-checks-${tag}-`))); dirs.push(d); return d; };
afterAll(() => { stops.forEach((s) => s()); dirs.forEach((d) => { try { rmSync(d, { recursive: true, force: true }); } catch { /* Windows */ } }); });
const put = (root: string, files: Record<string, string>) => {
  for (const [rel, text] of Object.entries(files)) { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), text); }
  return root;
};
const JOBS = join(import.meta.dir, '..', '..', 'bench', 'coding', 'jobs');
const job = (name: string, solved = false) => {
  const d = tmp(name);
  cpSync(join(JOBS, name, 'start'), d, { recursive: true });
  if (solved) cpSync(join(JOBS, name, 'solution'), d, { recursive: true, force: true });
  return d;
};
const ctxFor = (project: string) => ({ project, folders: [project], coding: true, signal: new AbortController().signal, progress: () => undefined } as unknown as ToolCtx);
const hasPython = !!(await findPython());
const browser = checkBrowser({ LOTUS_CHECK_BROWSER: process.env.LOTUS_CHECK_BROWSER ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : '') } as NodeJS.ProcessEnv);

describe('the terminal: what may run', () => {
  test('one command, no shell syntax', () => {
    expect(splitCommand('npm test')).toEqual({ argv: ['npm', 'test'] });
    expect(splitCommand('python convert.py 100 --from "c" --to \'f\'')).toEqual({ argv: ['python', 'convert.py', '100', '--from', 'c', '--to', 'f'] });
    expect(splitCommand('node -e "console.log(1 + 1)"')).toEqual({ argv: ['node', '-e', 'console.log(1 + 1)'] });
    expect(splitCommand('python -c "print(\'a|b\')"')).toEqual({ argv: ['python', '-c', "print('a|b')"] });
    for (const bad of ['npm test | tail', 'cd src && npm test', 'npm test; rm -rf /', 'node a.js > out.txt', 'echo $(whoami)', 'node `x`']) expect('error' in splitCommand(bad)).toBe(true);
    expect((splitCommand('cd src && npm test') as { error: string }).error).toContain('folder argument');
    expect('error' in splitCommand('python -c "unclosed')).toBe(true);
    // Code of several lines in quotes is one argument; a line break outside quotes is a second command.
    expect(splitCommand('python -c "import x\nprint(x.f())"')).toEqual({ argv: ['python', '-c', 'import x\nprint(x.f())'] });
    expect('error' in splitCommand('npm test\nnpm run build')).toBe(true);
  });

  test('tests, builds and runs run; installs ask; the rest is refused', () => {
    const v = (c: string) => classify((splitCommand(c) as { argv: string[] }).argv).kind;
    for (const c of ['npm test', 'npm run build', 'npm start', 'node app.js', 'node --test', 'python -m pytest -q', 'py -3 -m unittest', 'python3 stats.py data.csv', 'pytest', 'tsc --noEmit', 'go test ./...', 'cargo test', 'dotnet test', 'git status', 'git diff', 'yarn test', 'pnpm run lint', 'bun test', 'make', '"C:\\Program Files\\nodejs\\npm.cmd" test']) expect([c, v(c)]).toEqual([c, 'run']);
    for (const c of ['npm install', 'npm i lodash', 'npm ci', 'pip install requests', 'python -m pip install flask', 'yarn', 'yarn add react', 'go get x', 'cargo add serde', 'npx create-react-app x']) expect([c, v(c)]).toEqual([c, 'install']);
    for (const c of ['rm -rf src', 'del /s *.js', 'taskkill /IM node.exe /F', 'Stop-Process -Name node', 'kill 123', 'shutdown /s', 'powershell -c "ls"', 'bash run.sh', 'cmd /c dir', 'curl https://x.y', 'git commit -m x', 'git push', 'git reset --hard', 'npm publish', 'npm config set x', 'sudo npm test', 'run-tests.bat', 'format C:', 'notepad', 'python -m http.server 8000']) expect([c, v(c)]).toEqual([c, 'refuse']);
    // The 0.49 guard stays: process control is refused with the reason.
    const r = classify(['Stop-Process', '-Name', 'node']);
    expect(r.kind === 'refuse' && r.why).toContain('close or start other programs');
  });

  test('npx runs only tools the project has; others would download first (ask)', () => {
    const d = put(tmp('npx'), { 'node_modules/.bin/tsc': '', 'node_modules/.bin/tsc.cmd': '' });
    expect(classify(['npx', 'tsc', '--noEmit'], d).kind).toBe('run');
    expect(classify(['npx', 'eslint', '.'], d).kind).toBe('install');
  });

  test('Windows: npm.cmd goes through cmd.exe with every word quoted; Python is the real one', async () => {
    const which = (p: string) => (p === 'npm' ? 'C:\\Program Files\\nodejs\\npm.cmd' : p === 'node' ? 'C:\\Program Files\\nodejs\\node.exe' : null);
    const p = await prepare(['npm', 'run', 'test', '--', '--grep', 'a b'], 'C:\\proj', { win: true, which, python: async () => ['C:\\Windows\\py.exe', '-3'] });
    expect('cmd' in p && p.verbatim).toBe(true);
    if (!('cmd' in p)) return;
    expect(p.cmd.slice(1, 4)).toEqual(['/d', '/s', '/c']);
    expect(p.cmd[4]).toBe('""C:\\Program Files\\nodejs\\npm.cmd" run test -- --grep "a b""');
    const py = await prepare(['python', '-m', 'unittest'], 'C:\\proj', { win: true, which, python: async () => ['C:\\Windows\\py.exe', '-3'] });
    expect('cmd' in py && py.cmd).toEqual(['C:\\Windows\\py.exe', '-3', '-m', 'unittest']);
    // pytest not on PATH: python -m pytest.
    const pt = await prepare(['pytest', '-q'], 'C:\\proj', { win: true, which, python: async () => ['py', '-3'] });
    expect('cmd' in pt && pt.cmd).toEqual(['py', '-3', '-m', 'pytest', '-q']);
    expect(cmdQuote('plain')).toBe('plain');
    expect(cmdQuote('a b')).toBe('"a b"');
    expect(cmdQuote('say "hi"')).toBe('"say \\"hi\\""');
    expect(cmdQuote('100%')).toBe('"100"%""');
  });

  test('no Node.js on the PC: Lotus\'s own Bun runs node, npm test and node --test', async () => {
    const d = put(tmp('nonode'), { 'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test', start: 'node server.js' } }) });
    const none = () => null;
    const n = await prepare(['node', 'app.js'], d, { which: none, root: d });
    expect('cmd' in n && n.cmd.slice(-1)).toEqual(['app.js']);
    expect('cmd' in n && n.note).toContain('Node.js is not installed');
    const t = await prepare(['npm', 'test'], d, { which: none, root: d });
    expect('cmd' in t && t.cmd.slice(-1)).toEqual(['test']);
    const s = await prepare(['npm', 'start'], d, { which: none, root: d });
    expect('cmd' in s && s.cmd.slice(-2)).toEqual(['run', 'start']);
    const nt = await prepare(['node', '--test'], d, { which: none, root: d });
    expect('cmd' in nt && nt.cmd.slice(-1)).toEqual(['test']);
  });
});

describe('project.run', () => {
  test('runs in the project folder and reads back output and exit code', async () => {
    const d = put(tmp('run'), { 'app.js': 'console.log("cwd=" + process.cwd()); console.log("args=" + process.argv.slice(2).join(","));', 'sub/x.js': 'console.log("in sub"); process.exit(3);' });
    const r = await projectRun.run({ command: 'node app.js a "b c"' }, ctxFor(d));
    expect(r.ok).toBe(true);
    expect(r.text).toContain('exit code 0 (success)');
    expect(r.text).toContain(`cwd=${d}`);
    expect(r.text).toContain('args=a,b c');
    const sub = await projectRun.run({ command: 'node x.js', folder: 'sub' }, ctxFor(d));
    expect(sub.text).toContain('exit code 3 (failure)');
    expect(sub.text).toContain('in sub');
    expect(sub.summary).toContain('exit 3');
    expect((await projectRun.run({ command: 'node x.js', folder: '../..' }, ctxFor(d))).text).toContain('outside the project');
    expect((await projectRun.run({ command: 'rm -rf sub' }, ctxFor(d))).text).toContain('files.delete');
    // A made-up path ending in the project's name means the project.
    expect((await projectRun.run({ command: 'node app.js', folder: `projects/${d.split(/[\\/]/).pop()}` }, ctxFor(d))).text).toContain('exit code 0');
    expect((await projectRun.run({ command: 'node app.js', folder: 'nope' }, ctxFor(d))).text).toContain('Leave folder out');
    expect(existsSync(join(d, 'sub', 'x.js'))).toBe(true);
  });

  test('a command that never ends is stopped at the limit', async () => {
    const d = put(tmp('slow'), { 'server.js': 'setInterval(() => {}, 1000); console.log("listening");' });
    const t0 = Date.now();
    const r = await projectRun.run({ command: 'node server.js', seconds: 2 }, ctxFor(d));
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(r.ok).toBe(false);
    expect(r.text).toContain('still running after 2 s');
    expect(r.text).toContain('listening');
  });

  test('installs ask every time; tests and runs never do', () => {
    expect(projectRun.destructive!({ command: 'npm install left-pad' }, { folders: [], project: '/p' })).toContain('downloads packages');
    expect(projectRun.destructive!({ command: 'npm test' }, { folders: [], project: '/p' })).toBeNull();
    expect(projectRun.risk).toBe('write');
  });

  test('only coding runs get it, and the prompt says how to use it', () => {
    expect(CODING_TOOLS.has('project.run') && CODING_ONLY.has('project.run')).toBe(true);
    const d = put(tmp('prompt'), { 'package.json': '{"type":"module","scripts":{"test":"node --test"}}' });
    const p = codingPrompt(d);
    expect(p).toContain('project.run runs one command in the project folder');
    expect(p).toContain('before you finish it runs the tests');
    expect(p).toContain('(run it with project.run)');
  });

  test('npm test runs the real test script (job 06: fails at the start, passes when fixed)', async () => {
    const start = job('06-failing-tests-js');
    const r = await runCommandLine('npm test', start, start, { timeoutMs: 60_000 });
    expect(r.ok).toBe(false);
    expect(r.result!.output).toMatch(/fail/i);
    const fixed = job('06-failing-tests-js', true);
    expect((await runCommandLine('npm test', fixed, fixed, { timeoutMs: 60_000 })).ok).toBe(true);
  });
});

describe('checks after each change', () => {
  test('JavaScript syntax errors with line numbers', () => {
    expect(jsSyntax('const a = 1;\nfunction f( {\n return 2 }\n')[0]).toMatch(/^line 3:\d+: Expected/);
    expect(jsSyntax('export const x = 1;')).toEqual([]);
    expect(jsSyntax('const x: number = 1;', '.ts')).toEqual([]);
    expect(jsSyntax('const x: number = 1;', '.js').length).toBeGreaterThan(0);
  });

  test.skipIf(!hasPython)('Python syntax errors from Python itself', async () => {
    const d = put(tmp('py'), { 'ok.py': 'def f():\n    return 1\n', 'bad.py': 'def f(:\n    return 1\n' });
    const m = (await pySyntax([join(d, 'ok.py'), join(d, 'bad.py')]))!;
    expect(m.has(join(d, 'ok.py'))).toBe(false);
    expect(m.get(join(d, 'bad.py'))).toMatch(/^line 1:/);
  });

  test('imports: missing files and names that aren\'t exported', () => {
    const d = put(tmp('imp'), { 'src/user.js': 'export function getUser() {}\nexport const ROLE = 1;\n', 'src/a.js': "import { getUsr, ROLE } from './user.js';\nimport x from './gone.js';\n// import { nope } from './user.js';\n" });
    const p = jsImportProblems(join(d, 'src/a.js'), readFileSync(join(d, 'src/a.js'), 'utf8'));
    expect(p.length).toBe(2);
    expect(p[0]).toContain('{ getUsr }');
    expect(p[0]).toContain('getUser');
    expect(p[1]).toContain('"./gone.js", but there is no such file');
    expect(jsImportProblems(join(d, 'src/b.js'), "import { getUser as g } from './user';\nexport { ROLE } from './user.js';")).toEqual([]);
  });

  test('Python: from x import y where the project\'s x has no y', () => {
    const d = put(tmp('pyimp'), { 'app/__init__.py': '', 'app/models.py': 'class Member:\n    pass\n\nMAX = 3\n', 'app/storage.py': 'from .models import Member, MAX\nfrom app.models import Membr\nfrom app import models\nimport json\n' });
    const p = pyImportProblems(d, join(d, 'app/storage.py'), readFileSync(join(d, 'app/storage.py'), 'utf8'));
    expect(p).toEqual(['imports Membr from app.models, but app/models.py doesn\'t define it']);
  });

  test('module style: require() in a "type": "module" project; export in a classic page script', () => {
    const d = put(tmp('style'), { 'package.json': '{"type":"module"}', 'a.js': 'const fs = require("fs");\nmodule.exports = {};\n', 'index.html': '<script src="game.js"></script>', 'game.js': 'export function winner() {}\n' });
    expect(styleProblems(d, join(d, 'a.js'), readFileSync(join(d, 'a.js'), 'utf8'), [join(d, 'index.html')])[0]).toContain('"type": "module"');
    expect(styleProblems(d, join(d, 'game.js'), 'export function winner() {}\n', [join(d, 'index.html')])[0]).toContain('classic <script>');
  });

  test('pages: broken inline scripts and missing script files', () => {
    const p = pageProblems('/x/index.html', '<link rel="stylesheet" href="style.css"><script src="https://cdn.x/y.js"></script><script src="app.js"></script><script>let a = ;</script>');
    expect(p.some((x) => x.includes('syntax error'))).toBe(true);
    expect(p.some((x) => x.includes('<script src="app.js">'))).toBe(true);
    expect(p.some((x) => x.includes('style.css'))).toBe(true);
    expect(p.some((x) => x.includes('cdn.x'))).toBe(false);
  });

  test('quick check: a line for the model after each change', async () => {
    const d = put(tmp('quick'), { 'package.json': '{"type":"module"}', 'ok.js': 'export const a = 1;\n', 'bad.js': 'export const a = ;\n', 'notes.md': '# hi' });
    const c = new ProjectChecks(d, 'fix it');
    expect(await c.quick([join(d, 'ok.js')])).toContain('no syntax or import problems');
    const bad = await c.quick([join(d, 'bad.js')]);
    expect(bad).toContain('Problems in what you just wrote');
    expect(bad).toContain('bad.js: syntax error, line 1');
    expect(await c.quick([join(d, 'notes.md')])).toBe('');
  });
});

describe('checks before Done', () => {
  test('files the request names that don\'t exist yet must exist at the end', async () => {
    expect(namedFiles('Rename src/usr.js to src/user.js and delete old.js').map((f) => [f.name, f.dropped])).toEqual([['src/usr.js', false], ['src/user.js', false], ['old.js', true]]);
    const d = put(tmp('named'), { 'sales.csv': 'a,b\n1,2\n' });
    const c = new ProjectChecks(d, 'Write stats.py, a script I run as: python stats.py data.csv.');
    expect(c.expected).toEqual(['stats.py']);
    put(d, { 'other.py': 'print(1)\n' });
    const r = await c.final([join(d, 'other.py')]);
    expect(r.ok).toBe(false);
    expect(r.text).toContain('the request asks for stats.py');
  });

  test('which tests a project has', () => {
    expect(testCommands(put(tmp('t1'), { 'package.json': '{"scripts":{"test":"node --test"}}' }))).toEqual(['npm test']);
    expect(testCommands(put(tmp('t2'), { 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}', 'test/a.test.js': "import test from 'node:test';" }))).toEqual(['node --test']);
    expect(testCommands(put(tmp('t3'), { 'money.py': '', 'tests/__init__.py': '', 'tests/test_money.py': '' }))).toEqual(['python -m unittest discover']);
    expect(testCommands(put(tmp('t4'), { 'm.py': '', 'tests/test_m.py': '' }))).toEqual(['python -m unittest discover -s tests']);
    expect(testCommands(put(tmp('t5'), { 'm.py': '', 'test_m.py': '' }), { hasPytest: true })).toEqual(['python -m pytest -q']);
    expect(testCommands(put(tmp('t6'), { 'cart.js': '' }))).toEqual([]);
  });

  test('a test run that couldn\'t really run is not the model\'s fault', () => {
    expect(couldntRun('Ran 0 tests in 0.000s', '/x')).toBe('no tests were found');
    const d = put(tmp('nomods'), { 'package.json': '{"devDependencies":{"jest":"29"}}' });
    expect(couldntRun("'jest' is not recognized as an internal or external command", d)).toContain('not installed');
    expect(couldntRun('AssertionError: 4.5 !== 13.5', d)).toBeNull();
  });

  test('job 06: failing tests fail the check; the fix passes it', async () => {
    const start = job('06-failing-tests-js');
    const r = await new ProjectChecks(start, 'fix it', { browser: null }).final([join(start, 'src/text.js')]);
    expect(r.ok).toBe(false);
    expect(r.items.find((i) => i.name === 'npm test')!.detail).toContain('exit code');
    const fixed = job('06-failing-tests-js', true);
    const ok = await new ProjectChecks(fixed, 'fix it', { browser: null }).final([join(fixed, 'src/text.js')]);
    expect(ok.ok).toBe(true);
    expect(ok.summary).toContain('npm test');
  });

  test.skipIf(!hasPython)('job 11: python -m unittest, failing then passing', async () => {
    const start = job('11-failing-tests-py');
    const r = await new ProjectChecks(start, 'fix money.py', { browser: null }).final([join(start, 'money.py')]);
    expect(r.ok).toBe(false);
    expect(r.items.some((i) => i.name === 'python -m unittest discover' && !i.ok)).toBe(true);
    const fixed = job('11-failing-tests-py', true);
    expect((await new ProjectChecks(fixed, 'fix money.py', { browser: null }).final([join(fixed, 'money.py')])).ok).toBe(true);
  });

  test('the report: one line when all passes, every failure when not', () => {
    expect(report([{ name: 'npm test', ok: true, detail: '# pass 6' }, { name: 'index.html in a browser', ok: true, skipped: true, detail: 'no Chrome' }]).summary).toBe('Checks passed: npm test (not run: index.html in a browser, no Chrome)');
    const bad = report([{ name: 'npm test', ok: false, detail: 'exit code 1' }, { name: 'syntax and imports of 2 files', ok: true, detail: '' }]);
    expect(bad.ok).toBe(false);
    expect(bad.text).toBe('- npm test: exit code 1\nPassed: syntax and imports of 2 files.');
  });
});

describe.skipIf(!browser)('pages in a hidden browser', () => {
  test('errors a page throws, files it can\'t load, and a page that shows nothing', async () => {
    const d = put(tmp('page'), {
      'good.html': '<canvas id="c"></canvas><script type="module" src="game.js"></script>',
      'game.js': "import { step } from './physics.js';\naddEventListener('keydown', () => step());\n",
      'physics.js': 'export function step() { return 1; }\n',
      'bad.html': '<button id="b">Go</button><script src="app.js"></script><script src="missing.js"></script>',
      'app.js': "document.getElementById('b').addEventListener('click', () => { undefinedThing(); });\naddEventListener('keydown', (e) => { if (e.key === 'ArrowRight') null.x; });\n",
      'empty.html': '<div></div>',
    });
    const good = await checkPage(d, join(d, 'good.html'), browser!);
    expect(good).toEqual({ errors: [], empty: false });
    const bad = await checkPage(d, join(d, 'bad.html'), browser!);
    expect(bad.errors.some((e) => e.includes('undefinedThing is not defined'))).toBe(true);
    expect(bad.errors.some((e) => e.includes("Cannot read properties of null"))).toBe(true);
    expect(bad.errors.some((e) => e.includes('missing.js, which doesn\'t exist'))).toBe(true);
    expect((await checkPage(d, join(d, 'empty.html'), browser!)).empty).toBe(true);
  }, 60_000);

  test('job 20: the page that loads a changed script is opened before Done', async () => {
    const fixed = job('20-tictactoe-fix', true);
    const r = await new ProjectChecks(fixed, 'fix winner()', { browser }).final([join(fixed, 'game.js')]);
    expect(r.items.map((i) => i.name)).toContain('index.html in a browser');
    expect(r.ok).toBe(true);
  }, 60_000);
});

describe('the loop: Done only when the checks pass', () => {
  function harness(url: string, project: string, said: string) {
    const db = openDb(tmp('db'));
    const events: AgentEvent[] = [];
    const recorded: Step[] = [];
    const deps: AgentDeps = {
      llm: { backend: 'ollama', url, fetch },
      registry: new Registry(ALL_TOOLS),
      ctx: { db, studio: tmp('studio'), folders: [project], project, coding: true, memoryOn: false, fetch, kvSet: () => undefined, kvGet: () => null },
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
      record: (s) => recorded.push({ ...s }),
      approve: async () => true,
      checks: new ProjectChecks(project, said, { browser: null }),
    };
    const tools = ALL_TOOLS.filter((t) => CODING_TOOLS.has(t.name));
    const req = { runId: 'r1', model: 'fake', messages: [{ role: 'system', content: 'You code.' }, { role: 'user', content: said }] as WireMsg[], tools, approval: 'auto' as const, rules: parseRules(''), coding: true, maxTurns: 20 };
    return { deps, req, events, recorded };
  }

  test('a wrong fix is sent back with the failing test; the right one finishes Done', async () => {
    __clearCapCache();
    const d = job('06-failing-tests-js');
    const good = readFileSync(join(JOBS, '06-failing-tests-js', 'solution', 'src', 'text.js'), 'utf8');
    let n = 0;
    const ol = fakeOllama((ms) => {
      n++;
      const u = String(last(ms, 'user')?.content ?? '');
      if (n === 1) return { calls: [{ name: 'files_write', args: { path: 'src/text.js', content: 'export const countWords = (s) => 0;\n' } }] };
      if (n === 2) return { content: 'Fixed the code, all tests pass.' };
      if (u.includes('(Lotus check) Before you finish')) return { calls: [{ name: 'files_write', args: { path: 'src/text.js', content: good } }] };
      return { content: 'Fixed src/text.js; npm test passes.' };
    }, { capabilities: ['completion', 'tools'] });
    stops.push(ol.stop);
    const h = harness(ol.url, d, 'When I run npm test some tests fail. Fix the code.');
    const out = await runAgent(h.req, h.deps);
    // The first write was told at once that it has no syntax problems (it is wrong, not broken).
    const firstTool = ol.requests[1].messages.find((m) => m.role === 'tool') as { content: string };
    expect(firstTool.content).toContain('no syntax or import problems');
    // Finishing with a wrong fix ran the tests and sent it back.
    const back = ol.requests.map((r) => String(last(r.messages, 'user')?.content ?? '')).find((c) => c.includes('Before you finish'))!;
    expect(back).toContain('npm test');
    expect(back).toContain('Check 1 of 3');
    expect(out.finished).toBe(true);
    expect(out.checks).toEqual({ ok: true, summary: expect.stringContaining('Checks passed') });
    expect(out.content).toBe('Fixed src/text.js; npm test passes.');
    expect(out.steps.filter((s) => s.tool === 'project.check').map((s) => s.status)).toEqual(['error', 'done']);
    expect(h.events.some((e) => e.kind === 'checks' && e.ok)).toBe(true);
  }, 60_000);

  test('checks that still fail after 3 rounds: not Done, and the answer says what fails', async () => {
    __clearCapCache();
    const d = job('06-failing-tests-js');
    const ol = fakeOllama((ms) => {
      if (ms[ms.length - 1].role === 'tool') return { content: 'Done, all fixed.' };
      return { calls: [{ name: 'files_write', args: { path: 'src/text.js', content: `export const countWords = (s) => ${Math.random()};\n` } }] };
    }, { capabilities: ['completion', 'tools'] });
    stops.push(ol.stop);
    const h = harness(ol.url, d, 'Fix the failing tests.');
    const out = await runAgent(h.req, h.deps);
    expect(out.finished).toBe(false);
    expect(out.checks?.ok).toBe(false);
    expect(out.content).toContain("Lotus's checks still fail");
    expect(out.content).toContain('npm test');
    expect(out.steps.filter((s) => s.tool === 'project.check').length).toBe(4);
  }, 90_000);

  test('after 8 changes without finishing, Lotus checks and says to stop when all passes', async () => {
    __clearCapCache();
    const d = put(tmp('loopy'), { 'a.js': 'export const a = 1;\n' });
    let n = 0;
    const ol = fakeOllama(() => (++n <= 9 ? { calls: [{ name: 'files_write', args: { path: 'a.js', content: `export const a = ${n};\n` } }] } : { content: 'Done.' }), { capabilities: ['completion', 'tools'] });
    stops.push(ol.stop);
    const h = harness(ol.url, d, 'tweak a.js');
    await runAgent(h.req, h.deps);
    const eighth = ol.requests[8].messages.filter((m) => m.role === 'tool').pop() as { content: string };
    expect(eighth.content).toContain('After 8 changes Lotus checked the work');
    expect(eighth.content).toContain('stop changing files');
  }, 60_000);
});
