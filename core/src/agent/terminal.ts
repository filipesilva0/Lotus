// 0.50 coding mode's terminal: run one command in the project folder (tests, builds, the user's own
// scripts), the way a developer would in a terminal, but only from a safe list.
//
//   - one command at a time, no shell: no pipes, &&, redirects or $(…), so nothing can be chained on
//   - build, test and run commands run (npm test, node app.js, python -m pytest, tsc, go test, cargo test…)
//   - installs ask first (npm install, pip install…): they download code from the internet
//   - everything else is refused with a plain reason: deleting or moving files (files.delete / files.move
//     do that, with a copy kept), shells, downloads, git changes, and above all stopping or starting
//     other programs (0.49: a test script's "Stop-Process -Name node" closed every Node program on the PC)
//   - Windows-aware: npm.cmd and friends run through cmd.exe with safe quoting; "python" finds the real
//     Python (py -3), not the Microsoft Store shortcut
//   - no Node.js on the PC? JavaScript still runs on the Bun inside Lotus (node → bun, npm test → bun run
//     test, node --test → bun test)
//   - a time limit (60 s by default, 600 s at most), and the command and everything it started are
//     stopped when it runs out (only Lotus's own process tree, never anything else)

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { bunCommand, findPython } from '../sandbox';

export const TERMINAL_DEFAULT_S = 60;
export const TERMINAL_MAX_S = 600;
const MAX_KEEP = 200_000;
const SHOW = 6000;

/** Splits a command line into words, with "double" and 'single' quotes. Refuses shell syntax. */
export function splitCommand(line: string): { argv: string[] } | { error: string } {
  const s = String(line ?? '').trim();
  if (!s) return { error: 'There is no command.' };
  const argv: string[] = [];
  let cur = '', quote: '"' | "'" | null = null, any = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) { quote = null; continue; }
      if (c === '\\' && quote === '"' && (s[i + 1] === '"' || s[i + 1] === '\\')) { cur += s[++i]; continue; }
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; any = true; continue; }
    // 0.50a bench: a line break outside quotes is a second command; inside quotes (python -c "…") it is code.
    if (c === '\n' || c === '\r') return { error: 'Give one command per call (run each with its own project.run call). Code of several lines goes in quotes: python -c "…" or node -e "…", or better in a test file you run.' };
    if (/\s/.test(c)) { if (cur || any) argv.push(cur); cur = ''; any = false; continue; }
    if ('|&;<>`'.includes(c) || (c === '$' && s[i + 1] === '(')) {
      return { error: `Lotus runs one command at a time, without a shell: no pipes, &&, ;, redirects (> <) or $( ). Run each command with its own project.run call${c === '&' ? ' (and use the folder argument instead of cd)' : ''}.` };
    }
    cur += c; any = true;
  }
  if (quote) return { error: 'The command has a quote that is never closed.' };
  if (cur || any) argv.push(cur);
  if (!argv.length) return { error: 'There is no command.' };
  return { argv };
}

/** The program's plain name: "C:\\x\\npm.cmd" → "npm", "./gradlew" → "gradlew". */
export const programName = (p: string) => basename(p.replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '');

export type Verdict = { kind: 'run' } | { kind: 'install'; why: string } | { kind: 'refuse'; why: string };

const PROCESS = new Set(['taskkill', 'tskill', 'kill', 'pkill', 'killall', 'stop-process', 'spps', 'start-process', 'saps', 'shutdown', 'restart-computer', 'stop-computer', 'wmic', 'sc', 'net', 'reboot', 'halt', 'poweroff', 'start', 'open', 'xdg-open', 'explorer']);
const FILE_CMDS = new Set(['rm', 'del', 'erase', 'rmdir', 'rd', 'remove-item', 'ri', 'mv', 'move', 'move-item', 'ren', 'rename', 'cp', 'copy', 'xcopy', 'robocopy', 'copy-item', 'mkdir', 'md', 'touch', 'chmod', 'chown', 'icacls', 'attrib', 'format', 'diskpart', 'dd', 'echo', 'cat', 'type', 'more', 'ls', 'dir', 'find', 'findstr', 'grep', 'sed', 'awk', 'head', 'tail', 'set-content', 'out-file', 'new-item']);
const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh', 'fish', 'wsl', 'sudo', 'su', 'runas', 'doas', 'env', 'xargs', 'nohup', 'setx', 'reg', 'regedit', 'schtasks', 'crontab', 'iex', 'invoke-expression']);
const NET = new Set(['curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'ssh', 'scp', 'ftp', 'nc', 'ncat', 'telnet', 'certutil', 'bitsadmin']);
/** Tools that only check, build or test (run from node_modules/.bin when the project has them). */
const DEV_TOOLS = new Set(['tsc', 'eslint', 'prettier', 'jest', 'vitest', 'mocha', 'ava', 'tap', 'c8', 'nyc', 'ts-node', 'tsx', 'vite', 'webpack', 'rollup', 'esbuild', 'parcel', 'next', 'nuxt', 'astro', 'svelte-check', 'vue-tsc', 'biome', 'stylelint', 'htmlhint', 'playwright', 'cypress', 'karma']);
const PY_TOOLS = new Set(['pytest', 'py.test', 'mypy', 'ruff', 'flake8', 'pylint', 'black', 'isort', 'pyright', 'tox', 'nox', 'coverage', 'bandit', 'pycodestyle', 'pydocstyle']);
const BUILD = new Set(['make', 'cmake', 'ninja', 'mvn', 'mvnw', 'gradle', 'gradlew', 'javac', 'java', 'kotlinc', 'gcc', 'g++', 'clang', 'clang++', 'cl', 'msbuild', 'ruby', 'rspec', 'rake', 'php', 'phpunit', 'lua', 'perl', 'swift', 'dart', 'flutter', 'elixir', 'mix', 'zig', 'rustc', 'deno', 'tsc']);
const INSTALL_WORDS = new Set(['install', 'i', 'in', 'ci', 'add', 'update', 'up', 'upgrade', 'remove', 'rm', 'uninstall', 'un', 'r', 'get', 'require', 'link', 'unlink', 'dedupe', 'prune', 'audit']);
const NPM_RUN = new Set(['test', 't', 'tst', 'run', 'run-script', 'rum', 'urn', 'start', 'build', 'exec', 'x', 'ls', 'list', 'outdated', 'why', 'explain', 'view', 'info', '-v', '--version', 'version', 'help', 'pack', 'doctor']);
const GIT_LOOK = new Set(['status', 'diff', 'log', 'show', 'ls-files', 'blame', 'rev-parse', 'grep', 'shortlog', 'describe', '--version', 'version']);

const DOWNLOADS = 'it downloads packages from the internet and can change the project (Lotus asks you first)';

/** What may run: tests, builds and the project's own scripts; installs ask first; the rest is refused. */
export function classify(argv: string[], root?: string): Verdict {
  const prog = programName(argv[0] ?? '');
  const sub = (argv[1] ?? '').toLowerCase();
  const rest = argv.slice(1).map((a) => a.toLowerCase());
  if (!prog) return { kind: 'refuse', why: 'There is no command.' };
  if (PROCESS.has(prog)) return { kind: 'refuse', why: `"${argv[0]}" can close or start other programs on the user's computer. Lotus never stops or starts programs from a command. Run the project's tests or one script instead.` };
  if (FILE_CMDS.has(prog)) return { kind: 'refuse', why: `"${argv[0]}" is a file command. Use the file tools instead: files.read to look, files.list to list a folder, files.search to find text, files.write/files.edit to change, files.move to rename and files.delete to delete (Lotus keeps a copy so the user can undo).` };
  if (SHELLS.has(prog)) return { kind: 'refuse', why: `Lotus doesn't start shells or run commands through another program ("${argv[0]}"). Run the command itself, e.g. "npm test" or "python app.py".` };
  if (NET.has(prog)) return { kind: 'refuse', why: `Lotus doesn't download from a command ("${argv[0]}"). Use web.read to read a page.` };
  if (prog === 'git') {
    if (GIT_LOOK.has(sub) || (sub === 'branch' && argv.length === 2)) return { kind: 'run' };
    return { kind: 'refuse', why: `"git ${argv[1] ?? ''}" changes the repository. Commits, branches and resets are the user's call: Lotus only looks (git status, git diff, git log, git show).` };
  }
  if (prog === 'node' || prog === 'nodejs' || prog === 'bun' && !INSTALL_WORDS.has(sub)) {
    if (prog === 'bun' && ['upgrade', 'publish', 'link', 'pm', 'create', 'init'].includes(sub)) return { kind: 'refuse', why: `"bun ${sub}" isn't a test, build or run command.` };
    return { kind: 'run' };
  }
  if (prog === 'npm' || prog === 'pnpm' || prog === 'yarn' || prog === 'bun') {
    if (!sub && prog === 'yarn') return { kind: 'install', why: `"yarn" on its own installs the project's packages: ${DOWNLOADS}` };
    if (INSTALL_WORDS.has(sub)) return { kind: 'install', why: `"${prog} ${argv[1]}" ${DOWNLOADS}` };
    if (['publish', 'login', 'logout', 'adduser', 'token', 'owner', 'access', 'deprecate', 'unpublish', 'config', 'set', 'cache', 'init', 'create', 'dlx', 'global'].includes(sub)) return { kind: 'refuse', why: `"${prog} ${argv[1]}" changes things outside the project (the user's accounts or settings). Lotus only runs tests, builds and the project's scripts.` };
    if (prog === 'npm' && !NPM_RUN.has(sub)) return { kind: 'refuse', why: `"npm ${argv[1] ?? ''}" isn't a test, build or run command. Use npm test, npm run <script>, npm start or npm run build.` };
    return { kind: 'run' };
  }
  if (prog === 'npx' || prog === 'pnpx') {
    const tool = argv.slice(1).find((a) => !a.startsWith('-')) ?? '';
    if (!tool) return { kind: 'refuse', why: 'npx needs the tool to run, e.g. "npx tsc --noEmit".' };
    const local = root && localBin(root, tool);
    if (local) return { kind: 'run' };
    return { kind: 'install', why: `"${tool}" is not installed in this project, so npx would download it from the internet first (Lotus asks you)` };
  }
  if (prog === 'python' || prog === 'python3' || prog === 'py' || /^python3\.\d+$/.test(prog)) {
    const i = rest.indexOf('-m');
    const mod = i >= 0 ? rest[i + 1] ?? '' : '';
    if (mod === 'pip' || mod === 'pip3') {
      const verb = rest[i + 2] ?? '';
      if (['install', 'uninstall', 'download', 'wheel'].includes(verb)) return { kind: 'install', why: `"pip ${verb}" ${DOWNLOADS}` };
      return { kind: 'run' };
    }
    if (mod === 'http.server') return { kind: 'refuse', why: 'A web server never ends by itself, so it would only run until the time limit. Lotus opens the project\'s web pages in a hidden browser by itself before you finish; to test logic, run a test file with node or python.' };
    if (mod === 'venv' || mod === 'ensurepip') return { kind: 'install', why: `"python -m ${mod}" sets up a new Python environment (Lotus asks you first)` };
    return { kind: 'run' };
  }
  if (prog === 'pip' || prog === 'pip3' || prog === 'pipenv' || prog === 'poetry' || prog === 'uv' || prog === 'conda') {
    if (['install', 'uninstall', 'add', 'remove', 'sync', 'lock', 'update', 'download', 'create', 'pip'].includes(sub)) return { kind: 'install', why: `"${prog} ${argv[1]}" ${DOWNLOADS}` };
    if (prog === 'poetry' && sub === 'run' || prog === 'uv' && sub === 'run' || prog === 'pipenv' && sub === 'run') return { kind: 'run' };
    if (['list', 'show', 'freeze', 'check', '--version'].includes(sub)) return { kind: 'run' };
    return { kind: 'refuse', why: `"${prog} ${argv[1] ?? ''}" isn't a test, build or run command.` };
  }
  if (prog === 'go') {
    if (['test', 'build', 'vet', 'run', 'fmt', 'version', 'env', 'list'].includes(sub)) return { kind: 'run' };
    if (['get', 'install', 'mod'].includes(sub)) return { kind: 'install', why: `"go ${sub}" ${DOWNLOADS}` };
    return { kind: 'refuse', why: `"go ${argv[1] ?? ''}" isn't a test, build or run command.` };
  }
  if (prog === 'cargo') {
    if (['test', 'build', 'check', 'run', 'clippy', 'fmt', 'bench', 'doc', 'tree', 'metadata', '--version', 'version'].includes(sub)) return { kind: 'run' };
    if (['add', 'install', 'update', 'fetch', 'remove'].includes(sub)) return { kind: 'install', why: `"cargo ${sub}" ${DOWNLOADS}` };
    return { kind: 'refuse', why: `"cargo ${argv[1] ?? ''}" isn't a test, build or run command.` };
  }
  if (prog === 'dotnet') {
    if (['test', 'build', 'run', 'format', '--version', '--info'].includes(sub)) return { kind: 'run' };
    if (sub === 'add' || sub === 'restore' || sub === 'tool' || sub === 'new') return { kind: 'install', why: `"dotnet ${sub}" ${DOWNLOADS}` };
    return { kind: 'refuse', why: `"dotnet ${argv[1] ?? ''}" isn't a test, build or run command.` };
  }
  if (prog === 'composer' || prog === 'bundle' || prog === 'gem') {
    if (prog === 'bundle' && sub === 'exec') return { kind: 'run' };
    return { kind: 'install', why: `"${prog} ${argv[1] ?? ''}" ${DOWNLOADS}` };
  }
  if (DEV_TOOLS.has(prog) || PY_TOOLS.has(prog) || BUILD.has(prog)) return { kind: 'run' };
  // The project's own scripts (./run-tests.sh is a shell: refused above when called through bash; a
  // .bat/.ps1/.sh file run directly is a script of its own, so it is refused too).
  if (/\.(sh|bat|cmd|ps1|vbs|exe)$/i.test(argv[0])) return { kind: 'refuse', why: `Lotus doesn't run script files or programs directly ("${argv[0]}"): their commands can't be checked. Run the commands inside it one by one, or the project's tests.` };
  return { kind: 'refuse', why: `Lotus's terminal runs build, test and run commands only: node, npm/pnpm/yarn/bun, npx (installed tools), python, pytest, tsc, eslint, go, cargo, dotnet, make, java… "${argv[0]}" isn't one of them.` };
}

/** A tool installed in the project (node_modules/.bin/tsc, or tsc.cmd on Windows). */
export function localBin(root: string, tool: string, win = process.platform === 'win32'): string | null {
  const name = tool.replace(/@[^/]*$/, '').replace(/^@[^/]+\//, '');
  const dir = join(root, 'node_modules', '.bin');
  for (const n of win ? [`${name}.cmd`, `${name}.exe`, name] : [name]) { const p = join(dir, n); if (existsSync(p)) return p; }
  return null;
}

/** Quotes one word for cmd.exe (with /s /c and the whole line in quotes). */
export function cmdQuote(a: string): string {
  if (a && !/[\s"^&|<>()%!,;=]/.test(a)) return a;
  return `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1').replace(/%/g, '"%"')}"`;
}

export interface Prepared { cmd: string[]; shown: string; env: Record<string, string>; verbatim: boolean; note?: string }

const pkgScripts = (root: string): Record<string, string> => {
  try { return (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {}) as Record<string, string>; } catch { return {}; }
};

/**
 * Turns the model's words into the program to start on this PC: finds npm.cmd, the real Python, a
 * project's own tsc; falls back to Lotus's Bun when Node.js isn't installed; wraps .cmd/.bat files in
 * cmd.exe on Windows. `which` and `python` are injectable for tests.
 */
export async function prepare(argv: string[], cwd: string, o: { win?: boolean; which?: (p: string, path?: string) => string | null; python?: () => Promise<string[] | null>; root?: string } = {}): Promise<Prepared | { error: string }> {
  const win = o.win ?? process.platform === 'win32';
  const root = o.root ?? cwd;
  const binDirs = [join(cwd, 'node_modules', '.bin'), ...(root !== cwd ? [join(root, 'node_modules', '.bin')] : [])].filter(existsSync);
  const PATH = [...binDirs, process.env.PATH ?? process.env.Path ?? ''].filter(Boolean).join(delimiter);
  const which = o.which ?? ((p: string, path?: string) => Bun.which(p, { PATH: path ?? PATH }));
  const env: Record<string, string> = { CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', npm_config_update_notifier: 'false', npm_config_fund: 'false', PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PATH };
  const prog = programName(argv[0]);
  const args = argv.slice(1);
  const bun = bunCommand();
  const viaBun = (a: string[], note: string): Prepared => ({ cmd: [...bun.cmd, ...a], shown: argv.join(' '), env: { ...env, ...bun.env }, verbatim: false, note });
  const NO_NODE = 'Node.js is not installed on this computer, so Lotus ran it with its own JavaScript runtime (Bun).';
  let cmd: string[] | null = null;
  let note: string | undefined;

  if (prog === 'node' || prog === 'nodejs') {
    const node = which('node');
    if (node) cmd = [node, ...args];
    else if (args[0] === '--test') return viaBun(['test', ...args.slice(1)], NO_NODE);
    else return viaBun(args, NO_NODE);
  } else if (prog === 'npm' || prog === 'npx' || prog === 'pnpm' || prog === 'yarn' || prog === 'pnpx') {
    const exe = which(prog);
    if (exe) cmd = [exe, ...args];
    else if (prog === 'npm' || prog === 'npx') {
      if (prog === 'npx') return viaBun(['x', ...args], NO_NODE);
      const sub = (args[0] ?? '').toLowerCase();
      const script = ['test', 't', 'tst'].includes(sub) ? 'test' : sub === 'start' ? 'start' : ['run', 'run-script'].includes(sub) ? args[1] ?? '' : '';
      if (INSTALL_WORDS.has(sub)) return viaBun(['install', ...args.slice(1)], NO_NODE);
      if (!script) return { error: 'npm is not installed on this computer (Node.js isn\'t). Lotus can run npm test, npm start and npm run <script> without it.' };
      const body = pkgScripts(root)[script] ?? '';
      // `node --test` as the test script: Bun's own test runner runs node:test files.
      if (/^\s*node\s+--test\b/.test(body)) return viaBun(['test', ...body.trim().split(/\s+/).slice(2), ...args.slice(sub === 'run' || sub === 'run-script' ? 2 : 1)], NO_NODE);
      return viaBun(['run', script, ...args.slice(sub === 'run' || sub === 'run-script' ? 2 : 1)], NO_NODE);
    } else return { error: `${prog} is not installed on this computer. Use npm instead.` };
  } else if (prog === 'bun') {
    const exe = which('bun');
    if (exe) cmd = [exe, ...args];
    else return viaBun(args, 'Lotus ran it with its own Bun.');
  } else if (prog === 'python' || prog === 'python3' || prog === 'py' || /^python3\.\d+$/.test(prog)) {
    const py = await (o.python ?? findPython)();
    if (!py) return { error: 'Python is not installed on this computer, so Python code can\'t run here. Tell the user they can install Python 3 from python.org (tick "Add python.exe to PATH").' };
    cmd = [...py, ...(prog === 'py' && /^-\d/.test(args[0] ?? '') ? args.slice(1) : args)];
  } else if (PY_TOOLS.has(prog) && !which(prog)) {
    // pytest, mypy… not on PATH: the Python module of the same name.
    const py = await (o.python ?? findPython)();
    if (!py) return { error: 'Python is not installed on this computer.' };
    cmd = [...py, '-m', prog === 'py.test' ? 'pytest' : prog, ...args];
  } else {
    const local = localBin(root, prog, win) ?? (cwd !== root ? localBin(cwd, prog, win) : null);
    const exe = local ?? which(argv[0]) ?? which(prog);
    if (!exe) {
      if (DEV_TOOLS.has(prog)) return { error: `${prog} is not installed in this project (node_modules/.bin has no ${prog}). Install it with npm install --save-dev ${prog} (that asks the user), or check another way.` };
      return { error: `"${argv[0]}" is not installed on this computer.` };
    }
    cmd = [exe, ...args];
  }
  if (win && /\.(cmd|bat)$/i.test(cmd[0])) {
    if (cmd.some((a) => /[\r\n]/.test(a))) return { error: `${prog} can't take text of several lines here. Put the code in a file and run that file.` };
    // A .cmd/.bat needs cmd.exe. The line has no shell syntax (splitCommand refused it) and every word is quoted.
    const line = cmd.map(cmdQuote).join(' ');
    return { cmd: [process.env.ComSpec || 'cmd.exe', '/d', '/s', '/c', `"${line}"`], shown: argv.join(' '), env, verbatim: true, note };
  }
  return { cmd, shown: argv.join(' '), env, verbatim: false, note };
}

export interface TermResult { exitCode: number | null; output: string; timedOut: boolean; stopped: boolean; ms: number; cut: boolean }

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

/** Stops a process and everything it started (only that tree: Lotus's own command). */
function stopTree(pid: number | undefined, win: boolean) {
  if (!pid) return;
  try {
    if (win) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
}

/** Runs a prepared command in `cwd`, with a time limit; output (both streams, in order) kept short. */
export function runPrepared(p: Prepared, cwd: string, o: { timeoutMs: number; signal?: AbortSignal; onOutput?: (chunk: string) => void }): Promise<TermResult> {
  const win = process.platform === 'win32';
  const t0 = Date.now();
  return new Promise((done) => {
    let out = '', cut = false, timedOut = false, stopped = false;
    // Windows keeps "Path" (any case): one PATH only, or the project's node_modules/.bin could be lost.
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !(k.toUpperCase() === 'PATH' && 'PATH' in p.env)));
    const child = spawn(p.cmd[0], p.cmd.slice(1), { cwd, env: { ...base, ...p.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !win, windowsVerbatimArguments: p.verbatim });
    const take = (b: Buffer) => {
      const s = b.toString('utf8');
      o.onOutput?.(s);
      out += s;
      if (out.length > MAX_KEEP) { out = out.slice(0, 4000) + '\n…\n' + out.slice(-(MAX_KEEP - 8000)); cut = true; }
    };
    child.stdout?.on('data', take);
    child.stderr?.on('data', take);
    const timer = setTimeout(() => { timedOut = true; stopTree(child.pid, win); }, o.timeoutMs);
    const onAbort = () => { stopped = true; stopTree(child.pid, win); };
    o.signal?.addEventListener('abort', onAbort);
    let finished = false;
    const finish = (code: number | null, err?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      if (err) out += `${out ? '\n' : ''}${err.message}`;
      done({ exitCode: code, output: out.replace(ANSI, '').replace(/\r\n?/g, '\n'), timedOut, stopped, ms: Date.now() - t0, cut });
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  });
}

/** What the model reads: the end of the output matters most (test summaries, the last error). */
export function shortOutput(text: string, max = SHOW): string {
  const t = text.trimEnd();
  if (t.length <= max) return t;
  const head = Math.floor(max * 0.25);
  return `${t.slice(0, head)}\n… (${(t.length - max).toLocaleString('en')} characters cut) …\n${t.slice(-(max - head))}`;
}

/** Splits, checks and runs a command line in `cwd` (inside the project `root`). */
export async function runCommandLine(line: string, cwd: string, root: string, o: { timeoutMs: number; signal?: AbortSignal; allowInstall?: boolean }): Promise<{ ok: boolean; shown: string; result?: TermResult; error?: string; note?: string }> {
  const sp = splitCommand(line);
  if ('error' in sp) return { ok: false, shown: line, error: sp.error };
  const v = classify(sp.argv, root);
  if (v.kind === 'refuse') return { ok: false, shown: line, error: v.why };
  if (v.kind === 'install' && !o.allowInstall) return { ok: false, shown: line, error: `This needs the user's OK: ${v.why}.` };
  const p = await prepare(sp.argv, cwd, { root });
  if ('error' in p) return { ok: false, shown: line, error: p.error };
  const r = await runPrepared(p, cwd, o);
  return { ok: r.exitCode === 0 && !r.timedOut && !r.stopped, shown: p.shown, result: r, note: p.note };
}
