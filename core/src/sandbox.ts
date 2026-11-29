// 0.33: the locked box for running code (Chat's Run button on code blocks and the agent's code.run).
//
// Each run gets a new, empty folder in Lotus Studio/Sandbox/<id> and starts there. The box:
//   - gives the code a short, clean environment: no API keys, tokens or other settings from this PC,
//     and HOME / TEMP point inside the box;
//   - keeps it offline unless "online" is asked for (never in privacy mode): web requests and network
//     connections to anything but this computer are refused;
//   - lets it write, rename and delete only inside its own folder, and start no other programs
//     (JavaScript and Python; a shell script is a program of its own, so it can't be held this way);
//   - stops it after a time limit (30 s by default) and keeps at most 100 KB of output;
//   - lists exactly what it touched: files made, changed and deleted in its folder, files it read, and
//     each thing it tried that the box refused.
// JavaScript and TypeScript run on the Bun inside lotusd itself, so they work on every PC with nothing to
// install. Python runs when Python is installed. This stops everyday code from doing damage by accident;
// it is not a wall against code written on purpose to break out, so code.run still asks first.

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';

export type CodeLang = 'javascript' | 'typescript' | 'python' | 'shell' | 'powershell';

const TAGS: Record<string, CodeLang> = {
  js: 'javascript', javascript: 'javascript', node: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', typescript: 'typescript', tsx: 'typescript', bun: 'typescript', deno: 'typescript',
  py: 'python', python: 'python', python3: 'python', py3: 'python',
  sh: 'shell', bash: 'shell', zsh: 'shell', shell: 'shell', console: 'shell',
  ps1: 'powershell', powershell: 'powershell', pwsh: 'powershell',
};

/** The language of a code block's tag ("py", "TypeScript"), or null when Lotus can't run it. */
export function langOf(tag: unknown): CodeLang | null {
  return TAGS[String(tag ?? '').trim().toLowerCase()] ?? null;
}

/** Shell and PowerShell are real programs on the user's PC: the box can't hold them. */
export const unboxed = (l: CodeLang) => l === 'shell' || l === 'powershell';

export const LANG_LABEL: Record<CodeLang, string> = { javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python', shell: 'Shell', powershell: 'PowerShell' };

export interface Touched {
  path: string;
  change: 'created' | 'changed' | 'deleted' | 'read' | 'blocked';
  bytes?: number;
  /** For "blocked": what it tried ("write outside its folder", "go online", "start a program"). */
  why?: string;
}

export interface CodeResult {
  ok: boolean;
  lang: CodeLang;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  stopped: boolean;
  /** Output was longer than the limit and was cut. */
  cut: boolean;
  ms: number;
  /** The box's folder, relative to Lotus Studio ("Sandbox/box-…"). */
  folder: string;
  touched: Touched[];
  /** Whether the code was kept offline. */
  offline: boolean;
  /** Pictures and sounds the code made, relative to Lotus Studio (shown under the output). */
  media: string[];
}

export interface Runtimes { javascript: string[]; python: string[] | null; shell: string[] | null; powershell: string[] | null }

const MAX_OUT = 100_000;
const KEEP_BOXES = 30;
export const DEFAULT_TIMEOUT = 30_000;
export const MAX_TIMEOUT = 300_000;

/** The Bun that runs JavaScript: lotusd itself (a compiled Bun acts as Bun with BUN_BE_BUN=1), or bun in dev. */
export function bunCommand(execPath = process.execPath): { cmd: string[]; env: Record<string, string> } {
  const name = basename(execPath).toLowerCase();
  const plain = name === 'bun' || name === 'bun.exe';
  return { cmd: [execPath], env: plain ? {} : { BUN_BE_BUN: '1' } };
}

let pyCache: { at: number; cmd: string[] | null } | null = null;

/** A Python 3 that really runs (Windows' "python" can be the Microsoft Store shortcut that only opens the Store). */
export async function findPython(force = false): Promise<string[] | null> {
  if (!force && pyCache && Date.now() - pyCache.at < 5 * 60_000) return pyCache.cmd;
  const tries = process.platform === 'win32' ? [['py', '-3'], ['python'], ['python3']] : [['python3'], ['python']];
  let found: string[] | null = null;
  for (const t of tries) {
    const exe = Bun.which(t[0]);
    if (!exe) continue;
    try {
      const p = Bun.spawn([exe, ...t.slice(1), '-c', 'import sys; print(sys.version_info[0])'], { stdout: 'pipe', stderr: 'ignore', windowsHide: true } as Parameters<typeof Bun.spawn>[1]);
      const timer = setTimeout(() => p.kill(), 6000);
      const out = await new Response(p.stdout as ReadableStream).text();
      clearTimeout(timer);
      if ((await p.exited) === 0 && out.trim() === '3') { found = [exe, ...t.slice(1)]; break; }
    } catch { /* next */ }
  }
  pyCache = { at: Date.now(), cmd: found };
  return found;
}

export async function runtimes(): Promise<Runtimes> {
  const win = process.platform === 'win32';
  const bash = win ? null : Bun.which('bash') ?? Bun.which('sh');
  const pwsh = Bun.which('pwsh') ?? (win ? Bun.which('powershell') : null);
  return { javascript: bunCommand().cmd, python: await findPython(), shell: bash ? [bash] : null, powershell: pwsh ? [pwsh, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'] : null };
}

/** What the Run button needs to know: which languages run on this PC. */
export async function codeLangs(): Promise<{ lang: CodeLang; label: string; available: boolean; boxed: boolean }[]> {
  const r = await runtimes();
  return (['javascript', 'typescript', 'python', 'shell', 'powershell'] as CodeLang[]).map((lang) => ({
    lang, label: LANG_LABEL[lang], boxed: !unboxed(lang),
    available: lang === 'javascript' || lang === 'typescript' ? true : !!r[lang as 'python' | 'shell' | 'powershell'],
  }));
}

/**
 * The environment the code gets: only what programs need to start (PATH, the system folder, the
 * language and the CPU), nothing that could hold a key or a password. HOME and TEMP point into the box.
 */
export function cleanEnv(src: Record<string, string | undefined>, box: string, offline: boolean, proxies = true): Record<string, string> {
  const keep = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'windir', 'COMSPEC', 'PATHEXT', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'TERM'];
  const out: Record<string, string> = {};
  for (const k of keep) if (src[k] !== undefined) out[k] = String(src[k]);
  const tmp = join(box, '.tmp');
  Object.assign(out, { HOME: box, USERPROFILE: box, TMP: tmp, TEMP: tmp, TMPDIR: tmp, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', NO_COLOR: '1', FORCE_COLOR: '0' });
  if (offline && proxies) {
    // A dead proxy: most programs that honour these (curl, pip, requests, Bun's fetch) fail to go online.
    const dead = 'http://127.0.0.1:9';
    Object.assign(out, { HTTP_PROXY: dead, HTTPS_PROXY: dead, ALL_PROXY: dead, http_proxy: dead, https_proxy: dead, all_proxy: dead, NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1' });
  }
  return out;
}

// ── the guards that run inside the code's process ─────────────────────────

/** Loaded before JavaScript/TypeScript code (bun --preload). Paths in the touch log are JSON lines. */
export const JS_GUARD = String.raw`
const __fs = require('node:fs'), __fsp = require('node:fs/promises'), __path = require('node:path');
const __BOX = __path.resolve(process.env.LOTUS_BOX || process.cwd());
const __LOG = process.env.LOTUS_TOUCH_LOG || '';
const __OFF = process.env.LOTUS_OFFLINE === '1';
const __rawAppend = __fs.appendFileSync.bind(__fs);
const __note = (change, p, why) => { try { if (__LOG) __rawAppend(__LOG, JSON.stringify({ change, path: String(p), why }) + '\n'); } catch {} };
const __inBox = (p) => { try { const r = __path.relative(__BOX, __path.resolve(String(p))); return r === '' || (!r.startsWith('..') && !__path.isAbsolute(r)); } catch { return false; } };
const __pathOf = (p) => (p && typeof p === 'object' && 'href' in p) ? require('node:url').fileURLToPath(p) : p;
const __refuse = (what, p) => { __note('blocked', p, what); const e = new Error('Lotus locked box: this code may not ' + what + ' (' + p + '). It can only change files in its own folder.'); e.code = 'EPERM'; return e; };
const __writeFns = ['writeFile', 'appendFile', 'mkdir', 'rm', 'rmdir', 'unlink', 'truncate', 'chmod', 'chown', 'utimes', 'symlink', 'link', 'mkdtemp', 'cp', 'lchown', 'lutimes'];
const __twoPath = ['rename', 'copyFile', 'cp', 'symlink', 'link'];
for (const mod of [__fs, __fsp]) {
  for (const base of __writeFns.concat(__twoPath)) {
    for (const name of mod === __fsp ? [base] : [base, base + 'Sync']) {
      const orig = mod[name];
      if (typeof orig !== 'function') continue;
      mod[name] = function (a, b, ...rest) {
        const targets = __twoPath.includes(base) ? [b] : [a];
        if (base === 'rename') targets.push(a);
        for (const t of targets) { const p = __pathOf(t); if (typeof p === 'string' && !__inBox(p)) { const e = __refuse('write outside its folder', p); if (name.endsWith('Sync') || mod === __fsp) throw e; const cb = [b, ...rest].reverse().find((x) => typeof x === 'function'); if (cb) { cb(e); return; } throw e; } }
        return orig.call(this, a, b, ...rest);
      };
    }
  }
  for (const name of mod === __fsp ? ['open'] : ['open', 'openSync']) {
    const orig = mod[name];
    if (typeof orig !== 'function') continue;
    mod[name] = function (p, flags, ...rest) {
      const f = String(flags ?? 'r');
      const pp = __pathOf(p);
      if (typeof pp === 'string') { if (/[wa+]/.test(f) && !__inBox(pp)) { const e = __refuse('write outside its folder', pp); if (name === 'openSync' || mod === __fsp) throw e; const cb = [flags, ...rest].reverse().find((x) => typeof x === 'function'); if (cb) { cb(e); return; } throw e; } if (!/[wa+]/.test(f)) __note('read', pp); }
      return orig.call(this, p, flags, ...rest);
    };
  }
  for (const name of mod === __fsp ? ['readFile'] : ['readFile', 'readFileSync']) {
    const orig = mod[name];
    if (typeof orig !== 'function') continue;
    mod[name] = function (p, ...rest) { const pp = __pathOf(p); if (typeof pp === 'string') __note('read', pp); return orig.call(this, p, ...rest); };
  }
}
for (const name of ['createWriteStream']) { const orig = __fs[name]; __fs[name] = function (p, ...r) { const pp = __pathOf(p); if (typeof pp === 'string' && !__inBox(pp)) throw __refuse('write outside its folder', pp); return orig.call(this, p, ...r); }; }
if (typeof Bun !== 'undefined') {
  const __bw = Bun.write;
  try { Bun.write = function (dest, ...r) { const p = typeof dest === 'string' ? dest : (dest && dest.name) || ''; if (p && !__inBox(p)) throw __refuse('write outside its folder', p); return __bw.call(Bun, dest, ...r); }; } catch {}
  for (const k of ['spawn', 'spawnSync']) { try { Bun[k] = () => { throw __refuse('start other programs', 'Bun.' + k); }; } catch {} }
  try { Bun.$ = () => { throw __refuse('start other programs', 'Bun.$'); }; } catch {}
}
{ const cp = require('node:child_process'); for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[k] = () => { throw __refuse('start other programs', k); }; }
if (__OFF) {
  const __local = (h) => { h = String(h || '').replace(/^\[|\]$/g, '').toLowerCase(); return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === ''; };
  const __f = globalThis.fetch;
  globalThis.fetch = function (input, init) { let host = ''; try { host = new URL(typeof input === 'string' ? input : input.url || String(input)).hostname; } catch {} if (!__local(host)) { __note('blocked', host || String(input), 'go online'); return Promise.reject(new Error('Lotus locked box: this code runs offline, so it can\'t reach ' + host + '. Turn on "Let code go online" to allow it.')); } return __f(input, init); };
  const __WS = globalThis.WebSocket;
  if (__WS) globalThis.WebSocket = function (u, ...r) { let host = ''; try { host = new URL(String(u)).hostname; } catch {} if (!__local(host)) { __note('blocked', host, 'go online'); throw new Error('Lotus locked box: this code runs offline.'); } return new __WS(u, ...r); };
  const net = require('node:net'), tls = require('node:tls');
  for (const [mod, k] of [[net, 'connect'], [net, 'createConnection'], [tls, 'connect']]) { const orig = mod[k]; mod[k] = function (...a) { const o = a[0]; const host = typeof o === 'object' && o ? (o.host || o.hostname) : (typeof a[1] === 'string' ? a[1] : 'localhost'); if (!__local(host)) { __note('blocked', String(host), 'go online'); throw new Error('Lotus locked box: this code runs offline, so it can\'t reach ' + host + '.'); } return orig.apply(this, a); }; }
}
`;

/** Runs the user's Python file (main.py) with the same rules (python -I wrapper). */
export const PY_GUARD = String.raw`
import builtins, io, json, os, runpy, sys, socket
_BOX = os.path.realpath(os.environ.get('LOTUS_BOX') or os.getcwd())
_LOG = os.environ.get('LOTUS_TOUCH_LOG') or ''
_OFF = os.environ.get('LOTUS_OFFLINE') == '1'
_open = builtins.open
def _note(change, p, why=None):
    try:
        if _LOG:
            with _open(_LOG, 'a', encoding='utf-8') as f: f.write(json.dumps({'change': change, 'path': str(p), 'why': why}) + '\n')
    except Exception: pass
def _inbox(p):
    try:
        r = os.path.relpath(os.path.realpath(os.fspath(p)), _BOX)
        return r == '.' or not (r == '..' or r.startswith('..' + os.sep) or os.path.isabs(r))
    except Exception: return False
def _refuse(what, p):
    _note('blocked', p, what)
    return PermissionError('Lotus locked box: this code may not ' + what + ' (' + str(p) + '). It can only change files in its own folder.')
def _guarded_open(file, mode='r', *a, **k):
    if isinstance(file, (str, bytes, os.PathLike)):
        m = str(mode)
        if any(c in m for c in 'wax+'):
            if not _inbox(file): raise _refuse('write outside its folder', os.fspath(file))
        else: _note('read', os.fspath(file))
    return _open(file, mode, *a, **k)
builtins.open = _guarded_open
io.open = _guarded_open
def _wrap1(mod, name, what='write outside its folder'):
    f = getattr(mod, name, None)
    if f is None: return
    def g(p, *a, **k):
        if isinstance(p, (str, bytes, os.PathLike)) and not _inbox(p): raise _refuse(what, os.fspath(p))
        return f(p, *a, **k)
    setattr(mod, name, g)
def _wrap2(mod, name):
    f = getattr(mod, name, None)
    if f is None: return
    def g(a, b, *r, **k):
        for p in (a, b) if name in ('rename', 'replace', 'move') else (b,):
            if isinstance(p, (str, bytes, os.PathLike)) and not _inbox(p): raise _refuse('write outside its folder', os.fspath(p))
        return f(a, b, *r, **k)
    setattr(mod, name, g)
for n in ('remove', 'unlink', 'rmdir', 'mkdir', 'makedirs', 'removedirs', 'chmod', 'truncate', 'utime'): _wrap1(os, n)
for n in ('rename', 'replace', 'symlink', 'link'): _wrap2(os, n)
import shutil
_wrap1(shutil, 'rmtree')
for n in ('move', 'copy', 'copy2', 'copyfile', 'copytree'): _wrap2(shutil, n)
def _noprog(*a, **k): raise _refuse('start other programs', a[0] if a else 'a program')
for n in ('system', 'popen', 'execv', 'execve', 'execvp', 'execvpe', 'spawnv', 'spawnve', 'spawnl', 'startfile', 'fork', 'forkpty'):
    if hasattr(os, n): setattr(os, n, _noprog)
import subprocess
for n in ('Popen', 'run', 'call', 'check_call', 'check_output', 'getoutput', 'getstatusoutput'): setattr(subprocess, n, _noprog)
if _OFF:
    def _local(h):
        h = str(h or '').strip('[]').lower()
        return h in ('localhost', '127.0.0.1', '::1', '')
    _connect = socket.socket.connect
    def _guard_connect(self, addr):
        host = addr[0] if isinstance(addr, tuple) else ''
        if self.family in (socket.AF_INET, socket.AF_INET6) and not _local(host):
            _note('blocked', host, 'go online')
            raise ConnectionRefusedError('Lotus locked box: this code runs offline, so it can\'t reach ' + str(host) + '. Turn on "Let code go online" to allow it.')
        return _connect(self, addr)
    socket.socket.connect = _guard_connect
    _cex = socket.socket.connect_ex
    def _guard_cex(self, addr):
        _guard_connect(self, addr)
        return 0
    socket.socket.connect_ex = _guard_cex
    _gai = socket.getaddrinfo
    def _guard_gai(host, *a, **k):
        if not _local(host if isinstance(host, str) else (host or b'').decode('ascii', 'ignore')):
            _note('blocked', host, 'go online')
            raise socket.gaierror('Lotus locked box: this code runs offline, so it can\'t look up ' + str(host) + '.')
        return _gai(host, *a, **k)
    socket.getaddrinfo = _guard_gai
sys.argv = ['main.py']
sys.path.insert(0, _BOX)
runpy.run_path(os.path.join(_BOX, 'main.py'), run_name='__main__')
`;

// ── snapshots of the box (what changed) ───────────────────────────────────

type Snap = Map<string, { size: number; hash: string }>;

function snapshot(dir: string, skip: Set<string>): Snap {
  const out: Snap = new Map();
  const walk = (d: string, depth: number) => {
    if (depth > 8 || out.size > 5000) return;
    let list: import('node:fs').Dirent[] = [];
    try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const full = join(d, e.name);
      const rel = relative(dir, full).split(sep).join('/');
      if (skip.has(rel.split('/')[0])) continue;
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      if (!e.isFile()) continue;
      try {
        const st = statSync(full);
        const hash = st.size <= 8 * 1024 * 1024 ? createHash('sha1').update(readFileSync(full)).digest('hex') : `${st.size}:${st.mtimeMs}`;
        out.set(rel, { size: st.size, hash });
      } catch { /* gone */ }
    }
  };
  walk(dir, 0);
  return out;
}

/** What changed between two snapshots of the box: made, changed and deleted files. */
export function diffSnaps(before: Snap, after: Snap): Touched[] {
  const out: Touched[] = [];
  for (const [p, a] of after) {
    const b = before.get(p);
    if (!b) out.push({ path: p, change: 'created', bytes: a.size });
    else if (b.hash !== a.hash) out.push({ path: p, change: 'changed', bytes: a.size });
  }
  for (const [p] of before) if (!after.has(p)) out.push({ path: p, change: 'deleted' });
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

/** The guard's log: files read and things refused, once each, without Lotus's own guard files. */
export function readTouchLog(text: string, box: string): Touched[] {
  const out: Touched[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e: { change?: string; path?: string; why?: string };
    try { e = JSON.parse(line); } catch { continue; }
    if (e.change !== 'read' && e.change !== 'blocked') continue;
    let p = String(e.path ?? '');
    const rel = relative(box, p);
    if (p && !rel.startsWith('..') && !/^[a-z]:/i.test(rel) && !rel.startsWith('/')) p = rel.split(sep).join('/');
    if (e.change === 'read' && (/^\.lotus\//.test(p) || p === 'main.py' || /^main\.(m?js|ts)$/.test(p) || /\.(node|so|dll|dylib|pyc)$/.test(p) || /(^|[\\/])(node_modules|site-packages|lib[\\/]python|\.bun)[\\/]/i.test(p) || /^\/(usr|opt|proc|sys|etc|dev|Library|System)\//.test(p))) continue;
    const key = `${e.change}:${p}:${e.why ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: p, change: e.change, ...(e.why ? { why: e.why } : {}) });
    if (out.length >= 60) break;
  }
  return out;
}

const cutText = (s: string) => (s.length > MAX_OUT ? { text: `${s.slice(0, MAX_OUT)}\n…(cut at ${MAX_OUT.toLocaleString('en')} characters)`, cut: true } : { text: s, cut: false });

/** Keeps the newest boxes, deletes older ones (they only hold what earlier runs made). */
export function pruneBoxes(root: string, keep = KEEP_BOXES): void {
  let list: string[] = [];
  try { list = readdirSync(root).filter((n) => n.startsWith('box-')).sort(); } catch { return; }
  for (const n of list.slice(0, Math.max(0, list.length - keep))) { try { rmSync(join(root, n), { recursive: true, force: true }); } catch { /* in use */ } }
}

export interface RunCodeOpts {
  code: string;
  lang: CodeLang;
  studio: string;
  timeoutMs?: number;
  /** Let the code go online (never in privacy mode: the caller passes false then). */
  online?: boolean;
  signal?: AbortSignal;
  /** Copies of files given to the code (read-only for the original), by name. */
  inputs?: { name: string; from: string }[];
  /** Tests: a different Bun/Python. */
  runtimes?: Partial<Runtimes>;
}

const MEDIA = /\.(png|jpe?g|gif|webp|svg|wav|mp3|ogg|m4a|mp4|webm)$/i;

export async function runCode(o: RunCodeOpts): Promise<CodeResult> {
  const t0 = Date.now();
  const root = join(o.studio, 'Sandbox');
  mkdirSync(root, { recursive: true });
  pruneBoxes(root, KEEP_BOXES - 1);
  const id = `box-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 7)}`;
  mkdirSync(join(root, id, '.tmp'), { recursive: true });
  // The real path (macOS keeps temp and some home folders behind /var → /private/var links, Windows can
  // use short 8.3 names), so the guards, the traceback tidy-up and the change list all see one spelling.
  const box = realpathSync.native(join(root, id));
  const meta = join(box, '.lotus');
  mkdirSync(meta, { recursive: true });
  for (const f of o.inputs ?? []) {
    const name = basename(f.name).replace(/[<>:"|?*\x00-\x1f]/g, '_');
    if (name && existsSync(f.from)) copyFileSync(f.from, join(box, name));
  }
  const offline = !o.online;
  const log = join(meta, 'touched.log');
  writeFileSync(log, '');
  const rt: Runtimes = { ...(await runtimes()), ...(o.runtimes ?? {}) };
  // JavaScript and Python are held by their guard (which says what it refused); a dead proxy would only
  // turn that into a bare "connection refused". Shell scripts get the dead proxy.
  const env: Record<string, string> = { ...cleanEnv(process.env, box, offline, unboxed(o.lang)), LOTUS_BOX: box, LOTUS_TOUCH_LOG: log, LOTUS_OFFLINE: offline ? '1' : '0' };
  let argv: string[];
  const code = String(o.code ?? '');
  switch (o.lang) {
    case 'javascript': case 'typescript': {
      const file = o.lang === 'typescript' ? 'main.ts' : 'main.mjs';
      writeFileSync(join(box, file), code);
      writeFileSync(join(meta, 'guard.cjs'), JS_GUARD);
      const b = o.runtimes?.javascript ? { cmd: o.runtimes.javascript, env: {} as Record<string, string> } : bunCommand();
      Object.assign(env, b.env, { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', DO_NOT_TRACK: '1' });
      argv = [...b.cmd, '--no-install', '--preload', join(meta, 'guard.cjs'), join(box, file)];
      break;
    }
    case 'python': {
      if (!rt.python) throw new Error('Python is not installed on this computer. Install Python 3 from python.org (tick "Add to PATH"), then press Run again.');
      writeFileSync(join(box, 'main.py'), code);
      writeFileSync(join(meta, 'guard.py'), PY_GUARD);
      argv = [...rt.python, '-I', '-X', 'utf8', join(meta, 'guard.py')];
      break;
    }
    case 'shell': {
      if (!rt.shell) throw new Error('There is no shell (bash) on this computer. On Windows, use PowerShell.');
      writeFileSync(join(box, 'main.sh'), code);
      argv = [...rt.shell, join(box, 'main.sh')];
      break;
    }
    case 'powershell': {
      if (!rt.powershell) throw new Error('PowerShell is not installed on this computer.');
      writeFileSync(join(box, 'main.ps1'), code);
      argv = [...rt.powershell, join(box, 'main.ps1')];
      break;
    }
    default: throw new Error('Lotus can run JavaScript, TypeScript, Python, Shell and PowerShell code.');
  }
  const before = snapshot(box, new Set(['.lotus', '.tmp']));
  const timeout = Math.max(1000, Math.min(MAX_TIMEOUT, o.timeoutMs || DEFAULT_TIMEOUT));
  const proc = Bun.spawn(argv, { cwd: box, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', windowsHide: true } as Parameters<typeof Bun.spawn>[1]);
  let timedOut = false, stopped = false;
  const kill = () => {
    try {
      if (process.platform === 'win32' && proc.pid) Bun.spawnSync(['taskkill', '/T', '/F', '/PID', String(proc.pid)], { stdout: 'ignore', stderr: 'ignore', windowsHide: true } as Parameters<typeof Bun.spawnSync>[1]);
      proc.kill('SIGKILL');
    } catch { /* already gone */ }
  };
  const timer = setTimeout(() => { timedOut = true; kill(); }, timeout);
  const onAbort = () => { stopped = true; kill(); };
  o.signal?.addEventListener('abort', onAbort, { once: true });
  const read = async (s: ReadableStream | undefined) => {
    if (!s) return '';
    let out = '';
    const dec = new TextDecoder();
    for await (const chunk of s as unknown as AsyncIterable<Uint8Array>) {
      if (out.length < MAX_OUT + 1000) out += dec.decode(chunk, { stream: true });
    }
    return out;
  };
  const [rawOut, rawErr] = await Promise.all([read(proc.stdout as ReadableStream), read(proc.stderr as ReadableStream)]);
  const exitCode = await proc.exited;
  clearTimeout(timer);
  o.signal?.removeEventListener('abort', onAbort);
  const after = snapshot(box, new Set(['.lotus', '.tmp']));
  const changes = diffSnaps(before, after);
  let logText = '';
  try { logText = readFileSync(log, 'utf8'); } catch { /* none */ }
  const touched = [...changes, ...readTouchLog(logText, box).filter((t) => !(t.change === 'read' && changes.some((c) => c.path === t.path)))];
  const so = cutText(rawOut), se = cutText(tidyErr(rawErr, box));
  const folder = relative(realpathSync.native(o.studio), box).split(sep).join('/');
  return {
    ok: !timedOut && !stopped && exitCode === 0, lang: o.lang, exitCode: timedOut || stopped ? null : exitCode,
    stdout: so.text, stderr: se.text, timedOut, stopped, cut: so.cut || se.cut, ms: Date.now() - t0, folder, touched, offline,
    media: changes.filter((c) => c.change !== 'deleted' && MEDIA.test(c.path)).map((c) => `${folder}/${c.path}`).slice(0, 8),
  };
}

/** Error output without Lotus's own guard lines (a Python traceback starts in the wrapper). */
export function tidyErr(s: string, box: string): string {
  const lines = s.split('\n');
  const out: string[] = [];
  // The box's folder however the program spelled it (C:\Users\RUNNER~1 vs C:\Users\runneradmin, /var vs /private/var).
  const anyBox = new RegExp(`[^"'\\s]*${(box.split(/[\\/]/).pop() ?? box).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\\\/]`, 'gi');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const guardFrame = /[\\/]\.lotus[\\/]guard\.(py|cjs)/.test(l) || /File "<frozen runpy>"/.test(l) || /^\s+File ".*[\\/]runpy\.py"/.test(l);
    if (guardFrame) {
      if (/^\s+File /.test(l)) { while (i + 1 < lines.length && (/^\s{4}\S/.test(lines[i + 1]) || /^\s*[~^]+\s*$/.test(lines[i + 1])) && !/^\s+File /.test(lines[i + 1])) i++; }
      continue;
    }
    out.push(l.replace(anyBox, '').split(box + sep).join('').split(box + '/').join(''));
  }
  return out.join('\n').trim();
}

/** One short line for a run ("Done in 0.4 s · made 1 file", "Stopped after 30 s"). */
export function runSummary(r: Pick<CodeResult, 'ok' | 'exitCode' | 'timedOut' | 'stopped' | 'ms' | 'touched'>): string {
  const secs = r.ms < 10_000 ? (r.ms / 1000).toFixed(1) : String(Math.round(r.ms / 1000));
  const made = r.touched.filter((t) => t.change === 'created').length;
  const changed = r.touched.filter((t) => t.change === 'changed' || t.change === 'deleted').length;
  const blocked = r.touched.filter((t) => t.change === 'blocked').length;
  const bits = [made ? `made ${made} file${made === 1 ? '' : 's'}` : '', changed ? `changed ${changed}` : '', blocked ? `${blocked} thing${blocked === 1 ? '' : 's'} refused` : ''].filter(Boolean);
  const head = r.timedOut ? `Stopped after ${secs} s (time limit)` : r.stopped ? 'Stopped' : r.ok ? `Done in ${secs} s` : `Failed (exit code ${r.exitCode}) after ${secs} s`;
  return [head, ...bits].join(' · ');
}
