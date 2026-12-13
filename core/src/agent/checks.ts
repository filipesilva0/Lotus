// 0.50 coding mode checks its own work. The 0.49 bench's top failures were "claimed but wrong" fixes and
// web games that never loaded: the model said Done without ever running anything. Now Lotus checks:
//
//   after every change (instant, no programs started):
//     - syntax of JavaScript/TypeScript (Bun's parser), JSON, Python (Python's own parser) and the
//       scripts inside HTML pages
//     - imports: a ./file that doesn't exist, or a name the file doesn't export (JS) or define (Python)
//     - module style: require()/module.exports in a "type": "module" project; import/export in a script
//       a page loads as a classic script
//     - pages: <script src> and stylesheets that don't exist
//   before "Done" (and after every 8 changes, so a run can't edit passing code forever):
//     - all of the above for every changed file
//     - files the request names that still don't exist ("Write stats.py")
//     - the project's tests (npm test, node --test, pytest/unittest, go test, cargo test)
//     - a type check (tsc) and lint (eslint) when the project has them installed, for the changed files
//     - web pages, in a hidden browser (Chrome or Edge, headless): loaded from a local server, a few keys
//       pressed and a click, every error the page throws or logs, and files it couldn't load
// A run whose checks fail is told what failed (up to 3 times) and only counts as Done once they pass.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { SKIP_DIRS } from '../tools/files';
import { chromeCandidates } from '../tools/browser';
import { findPython } from '../sandbox';
import { CODE_EXT } from './coding';
import { localBin, runCommandLine, shortOutput } from './terminal';

export interface CheckItem { name: string; ok: boolean; skipped?: boolean; detail: string }
export interface CheckReport { ok: boolean; items: CheckItem[]; summary: string; text: string }

/** How many times a run that wants to finish is sent back to fix failing checks. */
export const MAX_CHECK_ROUNDS = 3;
/** After this many changes without finishing, Lotus checks anyway (and says so when all is well). */
export const CHANGES_BEFORE_CHECK = 8;

const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts']);
const rel = (root: string, p: string) => relative(root, p).split(sep).join('/');
const read = (p: string) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const isFile = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

// ─── syntax ─────────────────────────────────────────────────────────────────

const loaderOf = (ext: string): 'js' | 'jsx' | 'ts' | 'tsx' => (ext === '.ts' || ext === '.mts' || ext === '.cts' ? 'ts' : ext === '.tsx' ? 'tsx' : ext === '.jsx' ? 'jsx' : 'js');

interface BunMsg { message?: string; position?: { line?: number; column?: number; lineText?: string } | null }

/** Syntax errors in JavaScript/TypeScript text ("line 3: Expected "}" but found "2""), at most 3. */
export function jsSyntax(text: string, ext = '.js'): string[] {
  try {
    new Bun.Transpiler({ loader: loaderOf(ext) }).transformSync(text);
    return [];
  } catch (e) {
    const err = e as BunMsg & { errors?: BunMsg[] };
    const list: BunMsg[] = Array.isArray(err?.errors) && err.errors.length ? err.errors : [err];
    return list.slice(0, 3).map((m) => {
      const p = m.position;
      return `${p?.line ? `line ${p.line}${p.column !== undefined ? `:${p.column}` : ''}: ` : ''}${m.message ?? String(e)}${p?.lineText ? `\n    ${p.lineText.trim().slice(0, 160)}` : ''}`;
    });
  }
}

/** Python syntax errors for several files at once (Python's own parser), or null when Python isn't there. */
export async function pySyntax(files: string[], python: () => Promise<string[] | null> = findPython): Promise<Map<string, string> | null> {
  if (!files.length) return new Map();
  const py = await python();
  if (!py) return null;
  const prog = 'import ast,sys,json\nfor f in sys.argv[1:]:\n  try:\n    ast.parse(open(f,encoding="utf-8-sig").read(), f)\n  except SyntaxError as e:\n    print(json.dumps([f, "line %s: %s%s" % (e.lineno, e.msg, ("\\n    " + e.text.strip()[:160]) if e.text else "")]))\n  except Exception as e:\n    print(json.dumps([f, str(e)]))\n';
  const out = await new Promise<string>((done) => {
    let s = '';
    try {
      const c = spawn(py[0], [...py.slice(1), '-c', prog, ...files], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      const t = setTimeout(() => c.kill(), 15_000);
      c.stdout.on('data', (b: Buffer) => { s += b.toString('utf8'); });
      c.on('close', () => { clearTimeout(t); done(s); });
      c.on('error', () => { clearTimeout(t); done(''); });
    } catch { done(''); }
  });
  const m = new Map<string, string>();
  for (const line of out.split(/\r?\n/)) { try { const [f, msg] = JSON.parse(line); m.set(resolve(f), msg); } catch { /* not ours */ } }
  return m;
}

// ─── pages ──────────────────────────────────────────────────────────────────

interface PageScript { src?: string; module: boolean; inline?: string }
export function pageScripts(html: string): PageScript[] {
  const out: PageScript[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1];
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase() ?? '';
    if (type && !['module', 'text/javascript', 'application/javascript', 'text/babel'].includes(type)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    out.push({ src, module: type === 'module', inline: src ? undefined : m[2] });
  }
  return out;
}
const local = (u: string) => !!u && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u);
const cleanUrl = (u: string) => { const p = u.split(/[?#]/)[0]; try { return decodeURIComponent(p); } catch { return p; } };
/** A page's link as a file: "app.js" next to the page, "/app.js" from the page's folder (the site root when served). */
const refPath = (dir: string, u: string) => resolve(dir, `.${cleanUrl(u).startsWith('/') ? '' : '/'}${cleanUrl(u)}`);

/** Problems a page has on its own: broken inline scripts, and local scripts or stylesheets that don't exist. */
export function pageProblems(file: string, html: string): string[] {
  const out: string[] = [];
  const dir = dirname(file);
  for (const s of pageScripts(html)) {
    if (s.inline !== undefined && s.inline.trim()) {
      const errs = jsSyntax(s.inline);
      if (errs.length) out.push(`a <script> in the page has a syntax error: ${errs[0]}`);
      if (!s.module && /^\s*(?:export\s|import\s+[\w{*])/m.test(s.inline)) out.push('a classic <script> in the page uses import/export (only type="module" scripts can)');
      else if (s.module) out.push(...jsImportProblems(file, s.inline).map((p) => `a <script type="module"> in the page ${p}`));
    }
    if (s.src && local(s.src) && !existsSync(refPath(dir, s.src))) out.push(`<script src="${s.src}"> points to a file that doesn't exist`);
  }
  for (const m of html.matchAll(/<link\b[^>]*\brel\s*=\s*["']?stylesheet[^>]*>/gi)) {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1];
    if (href && local(href) && !existsSync(refPath(dir, href))) out.push(`<link href="${href}"> points to a stylesheet that doesn't exist`);
  }
  return out;
}

/** The project's pages (top two levels, at most 20). */
export function pagesIn(root: string): string[] {
  const out: string[] = [];
  const visit = (d: string, level: number) => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      if (/\.html?$/i.test(n) && isFile(p)) out.push(p);
      else if (level < 1 && !n.startsWith('.') && !SKIP_DIRS.has(n.toLowerCase())) { try { if (statSync(p).isDirectory()) visit(p, level + 1); } catch { /* gone */ } }
      if (out.length >= 20) return;
    }
  };
  visit(root, 0);
  return out;
}

/** Pages that load this script as a classic script (no import/export allowed in it). */
function classicLoaders(file: string, pages: string[]): string[] {
  return pages.filter((pg) => pageScripts(read(pg)).some((s) => s.src && !s.module && local(s.src) && refPath(dirname(pg), s.src) === file));
}

// ─── imports ────────────────────────────────────────────────────────────────

const JS_TRY = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '/index.js', '/index.ts', '/index.mjs'];
export function resolveJs(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const t of JS_TRY) if (isFile(base + t)) return base + t;
  // TypeScript projects import "./x.js" for x.ts.
  if (/\.js$/.test(base)) for (const t of ['.ts', '.tsx']) if (isFile(base.replace(/\.js$/, t))) return base.replace(/\.js$/, t);
  return null;
}

/** Names a JavaScript file exports, or null when it can't tell (export * from, CommonJS). */
export function jsExports(text: string): Set<string> | null {
  if (/export\s*\*\s*from/.test(text)) return null;
  const names = new Set<string>();
  for (const m of text.matchAll(/export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?|class|const|let|var|enum|interface|type|abstract\s+class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of text.matchAll(/export\s+(?:const|let|var)\s*\{([^}]*)\}/g)) for (const part of m[1].split(',')) { const n = part.split(':').pop()?.split('=')[0].trim(); if (n) names.add(n); }
  for (const m of text.matchAll(/export\s*(?:type\s*)?\{([^}]*)\}/g)) for (const part of m[1].split(',')) { const bits = part.trim().split(/\s+as\s+/); const n = (bits[1] ?? bits[0]).trim(); if (n) names.add(n); }
  if (/export\s+default\b/.test(text)) names.add('default');
  if (!names.size && /module\.exports|exports\.\w+\s*=/.test(text)) return null;
  return names;
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');

/** Imports in a JavaScript file that point nowhere, or ask for a name the file doesn't export. */
export function jsImportProblems(file: string, text: string): string[] {
  const out: string[] = [];
  const src = stripComments(text);
  const seen = new Set<string>();
  const specs: { spec: string; names: string[] }[] = [];
  for (const m of src.matchAll(/(?:^|[;\n])\s*(?:import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["']/g)) {
    const clause = m[1];
    const names: string[] = [];
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces && !/^\s*type\b/.test(clause)) for (const part of braces[1].split(',')) { const p = part.trim().replace(/^type\s+/, ''); if (!p || p.startsWith('type ')) continue; names.push(p.split(/\s+as\s+/)[0].trim()); }
    specs.push({ spec: m[2], names });
  }
  for (const m of src.matchAll(/(?:^|[;\n])\s*import\s+["']([^"']+)["']/g)) specs.push({ spec: m[1], names: [] });
  for (const m of src.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g)) specs.push({ spec: m[1], names: [] });
  for (const m of src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) specs.push({ spec: m[1], names: [] });
  for (const { spec, names } of specs) {
    if (!spec.startsWith('.') && !spec.startsWith('/')) continue;
    const key = `${spec}|${names.join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const target = resolveJs(file, spec);
    if (!target) { out.push(`imports "${spec}", but there is no such file`); continue; }
    if (!names.length || !JS_EXT.has(extname(target))) continue;
    const exp = jsExports(read(target));
    if (!exp) continue;
    const missing = names.filter((n) => n !== 'default' && !exp.has(n));
    if (missing.length) out.push(`imports ${missing.map((n) => `{ ${n} }`).join(', ')} from "${spec}", but ${basename(target)} doesn't export ${missing.length > 1 ? 'them' : 'it'} (it exports: ${[...exp].filter((n) => n !== 'default').slice(0, 12).join(', ') || 'nothing by name'})`);
  }
  return out;
}

/** Where a Python module lives in the project ("app.models" → app/models.py), or null. */
function resolvePy(root: string, file: string, mod: string): string | null {
  const dots = /^\.+/.exec(mod)?.[0].length ?? 0;
  const parts = mod.slice(dots).split('.').filter(Boolean);
  let bases: string[];
  if (dots) { let d = dirname(file); for (let i = 1; i < dots; i++) d = dirname(d); bases = [d]; }
  else bases = [root, dirname(file)];
  for (const b of bases) {
    const p = join(b, ...parts);
    if (parts.length && isFile(`${p}.py`)) return `${p}.py`;
    if (isFile(join(p, '__init__.py'))) return join(p, '__init__.py');
  }
  return null;
}

/** Names a Python file defines at its top level (functions, classes, variables, imports). */
export function pyNames(text: string): Set<string> | null {
  if (/^__all__\s*=|^from\s+\S+\s+import\s+\*/m.test(text)) return null;
  const n = new Set<string>();
  for (const m of text.matchAll(/^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/gm)) n.add(m[1]);
  for (const m of text.matchAll(/^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?::[^=\n]*)?=(?!=)/gm)) for (const x of m[1].split(',')) n.add(x.trim());
  for (const m of text.matchAll(/^from\s+\S+\s+import\s+\(?([^)\n]+)\)?/gm)) for (const x of m[1].split(',')) { const b = x.trim().split(/\s+as\s+/); if (b[0]) n.add((b[1] ?? b[0]).trim()); }
  for (const m of text.matchAll(/^import\s+([^\n]+)/gm)) for (const x of m[1].split(',')) { const b = x.trim().split(/\s+as\s+/); n.add((b[1] ?? b[0].split('.')[0]).trim()); }
  for (const m of text.matchAll(/^(?:if|try|else|elif|except|with|for)\b[^\n]*:\s*\n((?:[ \t]+[^\n]*\n?)*)/gm)) {
    for (const d of m[1].matchAll(/^[ \t]+(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)|^[ \t]+([A-Za-z_]\w*)\s*=(?!=)|^[ \t]+(?:from\s+\S+\s+)?import\s+([^\n]+)/gm)) {
      if (d[1] || d[2]) n.add(d[1] ?? d[2]);
      else if (d[3]) for (const x of d[3].split(',')) { const b = x.trim().split(/\s+as\s+/); n.add((b[1] ?? b[0].split('.')[0]).trim()); }
    }
  }
  return n;
}

/** `from x import y` lines in a Python file that ask for a name the project's module x doesn't define. */
export function pyImportProblems(root: string, file: string, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^[ \t]*from\s+(\.*[\w.]*)\s+import\s+\(?([^)\n#]+)\)?/gm)) {
    const mod = m[1];
    const names = m[2].split(',').map((x) => x.trim().split(/\s+as\s+/)[0].trim()).filter((x) => x && x !== '*');
    const target = resolvePy(root, file, mod);
    if (!target) { if (mod.startsWith('.')) out.push(`imports from "${mod}", but there is no such module`); continue; }
    const defined = pyNames(read(target));
    if (!defined) continue;
    // A name can also be a submodule of a package ("from app import models").
    const missing = names.filter((n) => !defined.has(n) && !(basename(target) === '__init__.py' && (isFile(join(dirname(target), `${n}.py`)) || isFile(join(dirname(target), n, '__init__.py')))));
    if (missing.length) out.push(`imports ${missing.join(', ')} from ${mod}, but ${rel(root, target)} doesn't define ${missing.length > 1 ? 'them' : 'it'}`);
  }
  return out;
}

// ─── module style ───────────────────────────────────────────────────────────

/** The package.json that rules a file (the nearest one up to the project folder). */
function packageType(root: string, file: string): 'module' | 'commonjs' | null {
  let d = dirname(file);
  for (;;) {
    const p = join(d, 'package.json');
    if (isFile(p)) { try { return JSON.parse(read(p)).type === 'module' ? 'module' : 'commonjs'; } catch { return null; } }
    if (d === root || dirname(d) === d || !d.startsWith(root)) return null;
    d = dirname(d);
  }
}

export function styleProblems(root: string, file: string, text: string, pages: string[]): string[] {
  const out: string[] = [];
  const ext = extname(file).toLowerCase();
  const src = stripComments(text);
  if (ext === '.js' && packageType(root, file) === 'module' && /(?:^|[^.\w])(?:require\s*\(\s*["']|module\.exports\b|exports\.[A-Za-z_$][\w$]*\s*=)/m.test(src)) {
    out.push('uses require()/module.exports, but package.json says "type": "module": use import/export');
  }
  if ((ext === '.js' || ext === '.mjs') && /^\s*(?:export\s|import\s+[\w{*"'])/m.test(src)) {
    const by = classicLoaders(file, pages);
    if (by.length) out.push(`uses import/export, but ${by.map((p) => basename(p)).join(', ')} loads it as a classic <script> (add type="module" to that tag, or don't use import/export)`);
  }
  return out;
}

// ─── the files a request names ──────────────────────────────────────────────

/** Code files a request names (with folders: "src/user.js", "shop/coupons.py"). */
export function namedFiles(said: string): { name: string; dropped: boolean }[] {
  const out: { name: string; dropped: boolean }[] = [];
  for (const m of said.matchAll(/(?:^|[\s"'`(])((?:[\w-]+\/)*[\w-]+(\.[a-z0-9]{1,5}))(?=$|[\s"'`),.;:!?])/gi)) {
    if (!CODE_EXT.has(m[2].toLowerCase()) && m[2].toLowerCase() !== '.json') continue;
    const before = said.slice(Math.max(0, m.index - 40), m.index + 1);
    const dropped = /\b(delete|remove|get rid of|drop)\b[^.]*$/i.test(before);
    if (!out.some((x) => x.name === m[1])) out.push({ name: m[1], dropped });
  }
  return out;
}

/** Is there a file with this name in the project (as given, or anywhere in the top 3 levels)? */
export function findNamed(root: string, name: string): boolean {
  if (existsSync(join(root, name))) return true;
  if (name.includes('/')) return false;
  let found = false;
  const visit = (d: string, level: number) => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (found) return;
      if (n === name) { found = true; return; }
      if (level < 3 && !n.startsWith('.') && !SKIP_DIRS.has(n.toLowerCase())) { const p = join(d, n); try { if (statSync(p).isDirectory()) visit(p, level + 1); } catch { /* gone */ } }
    }
  };
  visit(root, 0);
  return found;
}

// ─── tests, types, lint ─────────────────────────────────────────────────────

const PY_TEST = /^test_.*\.py$|_test\.py$/;

/** The commands that run the project's tests, if it has any. */
export function testCommands(root: string, o: { hasPytest?: boolean; which?: (p: string) => string | null } = {}): string[] {
  const out: string[] = [];
  const which = o.which ?? ((p: string) => Bun.which(p));
  let pkg: { scripts?: Record<string, string> } | null = null;
  try { pkg = JSON.parse(read(join(root, 'package.json'))); } catch { /* none */ }
  const test = pkg?.scripts?.test;
  if (test && !/no test specified/i.test(test)) out.push('npm test');
  else {
    // node:test files without a test script.
    const files = ['test', 'tests', '__tests__', '.'].flatMap((d) => { try { return readdirSync(join(root, d)).filter((n) => /\.test\.(m?js|cjs)$|^test.*\.m?js$/.test(n)).map((n) => join(root, d, n)); } catch { return []; } });
    if (files.some((f) => /from\s+["']node:test["']|require\(["']node:test["']\)/.test(read(f)))) out.push('node --test');
  }
  const names = (d: string) => { try { return readdirSync(join(root, d)); } catch { return [] as string[]; } };
  const top = names('.').filter((n) => PY_TEST.test(n));
  const testDirs = ['tests', 'test'].filter((d) => names(d).some((n) => PY_TEST.test(n)));
  if (top.length || testDirs.length) {
    if (o.hasPytest) out.push('python -m pytest -q');
    else {
      const pkgDirs = testDirs.filter((d) => existsSync(join(root, d, '__init__.py')));
      if (top.length || pkgDirs.length) out.push(top.some((n) => n.startsWith('test')) || pkgDirs.length ? 'python -m unittest discover' : 'python -m unittest discover -p "*_test.py"');
      for (const d of testDirs.filter((x) => !pkgDirs.includes(x))) out.push(`python -m unittest discover -s ${d}`);
    }
  }
  if (existsSync(join(root, 'go.mod')) && which('go')) out.push('go test ./...');
  if (existsSync(join(root, 'Cargo.toml')) && which('cargo')) out.push('cargo test');
  return out;
}

async function hasPytest(): Promise<boolean> {
  const py = await findPython();
  if (!py) return false;
  return new Promise((done) => {
    try {
      const c = spawn(py[0], [...py.slice(1), '-c', 'import pytest'], { stdio: 'ignore', windowsHide: true });
      const t = setTimeout(() => { c.kill(); done(false); }, 10_000);
      c.on('close', (code) => { clearTimeout(t); done(code === 0); });
      c.on('error', () => { clearTimeout(t); done(false); });
    } catch { done(false); }
  });
}

/** A test run that couldn't really run (nothing installed, no tests found): not the model's fault. */
export function couldntRun(output: string, root: string): string | null {
  if (/Ran 0 tests|no tests ran|collected 0 items|No test files found|No tests found|0 tests? (?:passed|ran)/i.test(output)) return 'no tests were found';
  const noModules = !existsSync(join(root, 'node_modules'));
  let deps = false;
  try { const p = JSON.parse(read(join(root, 'package.json'))); deps = !!(p.dependencies || p.devDependencies); } catch { /* none */ }
  if (noModules && deps && /is not recognized as an internal|command not found|Cannot find (?:module|package) '(?![./])|ERR_MODULE_NOT_FOUND[\s\S]*?Cannot find package/i.test(output)) return 'the project\'s packages are not installed (npm install was never run)';
  if (/No module named pytest/i.test(output)) return 'pytest is not installed';
  return null;
}

// ─── the hidden browser ─────────────────────────────────────────────────────

/** A Chrome, Edge or Chromium for page checks (LOTUS_CHECK_BROWSER wins), or null. */
export function checkBrowser(env = process.env): string | null {
  const own = env.LOTUS_CHECK_BROWSER;
  if (own === 'off') return null;
  if (own && existsSync(own)) return own;
  return chromeCandidates().find((p) => existsSync(p)) ?? null;
}

const MIME: Record<string, string> = { '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.cjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ico': 'image/x-icon', '.txt': 'text/plain', '.wasm': 'application/wasm' };

export interface PageResult { errors: string[]; empty: boolean; note?: string }

/**
 * Opens a page of the project in a hidden browser (headless Chrome/Edge with its own throwaway profile),
 * served from a local server so modules load as they would online. Presses a few keys and clicks, then
 * reports every error the page threw or logged and every file it couldn't load.
 */
export async function checkPage(root: string, page: string, exe: string, o: { signal?: AbortSignal; waitMs?: number } = {}): Promise<PageResult> {
  const missing = new Set<string>();
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      const path = cleanUrl(new URL(req.url).pathname);
      const abs = resolve(root, `.${path}`);
      if (!abs.startsWith(root)) return new Response('no', { status: 403 });
      if (!isFile(abs)) { if (!/favicon\.ico$/.test(path)) missing.add(path.slice(1)); return new Response('not found', { status: 404 }); }
      return new Response(Bun.file(abs), { headers: { 'content-type': MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' } });
    },
  });
  const profile = mkdtempSync(join(tmpdir(), 'lotus-check-'));
  const win = process.platform === 'win32';
  const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-sync', '--mute-audio', '--window-size=1024,768', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'];
  if (!win && process.getuid?.() === 0) args.unshift('--no-sandbox');
  const proc = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, detached: !win });
  const stop = () => {
    try { if (win) spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else process.kill(-proc.pid!, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch { /* gone */ } }
  };
  const errors: string[] = [];
  const add = (e: string) => { const t = e.trim().split('\n').slice(0, 3).join('\n').slice(0, 400); if (t && !errors.includes(t)) errors.push(t); };
  let ws: WebSocket | null = null;
  try {
    const wsUrl = await new Promise<string>((ok, fail) => {
      let buf = '';
      const t = setTimeout(() => fail(new Error('the browser did not start in 20 s')), 20_000);
      proc.stderr!.on('data', (b: Buffer) => { buf += b.toString(); const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf); if (m) { clearTimeout(t); ok(m[1]); } });
      // Some builds don't print it (Windows GUI apps): the profile's DevToolsActivePort file says it too.
      const poll = setInterval(() => {
        try {
          const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/);
          if (port && path) { clearInterval(poll); clearTimeout(t); ok(`ws://127.0.0.1:${port.trim()}${path.trim()}`); }
        } catch { /* not yet */ }
      }, 200);
      setTimeout(() => clearInterval(poll), 21_000);
      proc.on('error', (e) => { clearTimeout(t); fail(e); });
      proc.on('exit', () => { clearTimeout(t); fail(new Error('the browser closed at once')); });
    });
    ws = new WebSocket(wsUrl);
    await new Promise<void>((ok, fail) => { ws!.onopen = () => ok(); ws!.onerror = () => fail(new Error('could not talk to the browser')); });
    let seq = 0;
    const wait = new Map<number, (v: any) => void>();
    let loaded: (() => void) | null = null;
    let session = '';
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && wait.has(m.id)) { wait.get(m.id)!(m.result ?? { error: m.error }); wait.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        const where = d.url ? ` (${d.url.replace(/^http:\/\/127\.0\.0\.1:\d+\//, '')}:${(d.lineNumber ?? 0) + 1})` : '';
        add(`${d.exception?.description?.split('\n')[0] ?? d.text}${where}`);
      } else if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) {
        add(`console.error: ${m.params.args.map((a: any) => a.value ?? a.description ?? '').join(' ')}`);
      } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        const e = m.params.entry;
        if (/favicon\.ico/.test(e.url ?? '')) return;
        add(`${e.text}${e.url ? ` (${String(e.url).replace(/^http:\/\/127\.0\.0\.1:\d+\//, '')})` : ''}`);
      } else if (m.method === 'Page.loadEventFired') loaded?.();
    };
    const send = (method: string, params: Record<string, unknown> = {}, withSession = true) => new Promise<any>((ok) => {
      const id = ++seq;
      wait.set(id, ok);
      ws!.send(JSON.stringify({ id, method, params, ...(withSession && session ? { sessionId: session } : {}) }));
      setTimeout(() => { if (wait.has(id)) { wait.delete(id); ok({ error: 'timeout' }); } }, 10_000);
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, false);
    session = (await send('Target.attachToTarget', { targetId, flatten: true }, false)).sessionId;
    await Promise.all([send('Runtime.enable'), send('Log.enable'), send('Page.enable')]);
    const url = `http://127.0.0.1:${server.port}/${rel(root, page).split('/').map(encodeURIComponent).join('/')}`;
    const isLoaded = new Promise<void>((ok) => { loaded = ok; setTimeout(ok, 10_000); });
    await send('Page.navigate', { url });
    await isLoaded;
    await Bun.sleep(o.waitMs ?? 1200);
    // Play a little: the keys games use, Enter, a click in the middle and on the first button.
    for (const key of [['ArrowRight', 39], ['ArrowUp', 38], ['ArrowLeft', 37], [' ', 32], ['Enter', 13]] as const) {
      const code = key[0] === ' ' ? 'Space' : key[0];
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: key[0], code, windowsVirtualKeyCode: key[1], ...(key[0] === ' ' ? { text: ' ' } : {}) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: key[0], code, windowsVirtualKeyCode: key[1] });
      await Bun.sleep(60);
    }
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 512, y: 384, button: 'left', clickCount: 1 });
    await send('Runtime.evaluate', { expression: 'void (document.querySelector("button, [role=button]")?.click())' });
    await Bun.sleep(700);
    const look = await send('Runtime.evaluate', { expression: 'JSON.stringify({ text: document.body ? document.body.innerText.trim().length : 0, els: document.querySelectorAll("canvas,button,input,select,textarea,svg,img,video").length })', returnByValue: true });
    let empty = false;
    try { const v = JSON.parse(look.result?.value ?? '{}'); empty = !v.text && !v.els; } catch { /* unknown */ }
    for (const m of missing) add(`the page asked for ${m}, which doesn't exist (404)`);
    try { ws.send(JSON.stringify({ id: ++seq, method: 'Browser.close' })); } catch { /* closing anyway */ }
    return { errors: errors.filter((e) => !/Failed to load resource: the server responded with a status of 404/.test(e) || !missing.size).slice(0, 8), empty };
  } catch (e) {
    return { errors: [], empty: false, note: `the page couldn't be opened in a hidden browser (${(e as Error).message})` };
  } finally {
    try { ws?.close(); } catch { /* closed */ }
    stop();
    server.stop(true);
    setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch { /* Windows keeps it a moment longer */ } }, 1500);
  }
}

// ─── the whole check ────────────────────────────────────────────────────────

export interface ChecksOptions {
  /** Which browser opens pages (null: none, page checks are skipped). Default: Chrome/Edge if installed. */
  browser?: string | null;
  python?: () => Promise<string[] | null>;
  /** Time limit for one test command (default 180 s). */
  testSeconds?: number;
  /** Only the instant checks (tests, types and pages skipped). */
  quickOnly?: boolean;
}

/**
 * The checks of one coding run in one project. Made when the run starts (so it knows which files the
 * request names that don't exist yet).
 */
export class ProjectChecks {
  readonly root: string;
  /** Files the request names that weren't there at the start ("Write stats.py"): they must exist at the end. */
  readonly expected: string[];
  private o: ChecksOptions;
  constructor(root: string, said: string, o: ChecksOptions = {}) {
    this.root = realish(resolve(root));
    this.o = o;
    this.expected = namedFiles(said).filter((f) => !f.dropped && !findNamed(this.root, f.name)).map((f) => f.name);
  }

  /** Problems in these files that can be found without running anything (file → problems). */
  async problems(files: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const add = (f: string, p: string[]) => { if (p.length) out.set(f, [...(out.get(f) ?? []), ...p]); };
    const pages = pagesIn(this.root);
    const py: string[] = [];
    for (const f of files) {
      if (!isFile(f)) continue;
      const ext = extname(f).toLowerCase();
      const text = read(f);
      if (JS_EXT.has(ext)) {
        const syn = jsSyntax(text, ext);
        add(f, syn.map((e) => `syntax error, ${e}`));
        if (!syn.length) add(f, [...styleProblems(this.root, f, text, pages), ...jsImportProblems(f, text)]);
      } else if (ext === '.json') {
        try { JSON.parse(text); } catch (e) { add(f, [`not valid JSON: ${(e as Error).message}`]); }
      } else if (ext === '.py') py.push(f);
      else if (ext === '.html' || ext === '.htm') add(f, pageProblems(f, text));
    }
    if (py.length) {
      const syn = await pySyntax(py, this.o.python);
      for (const f of py) {
        const e = syn?.get(resolve(f));
        if (e) add(f, [`syntax error, ${e}`]);
        else add(f, pyImportProblems(this.root, f, read(f)));
      }
    }
    return out;
  }

  /** One line for the model after it changed these files: what Lotus found, or that they look right. */
  async quick(files: string[]): Promise<string> {
    const code = files.filter((f) => isFile(f) && (JS_EXT.has(extname(f).toLowerCase()) || ['.py', '.json', '.html', '.htm'].includes(extname(f).toLowerCase())));
    if (!code.length) return '';
    const found = await this.problems(code);
    if (!found.size) return `(Lotus check) ${code.map((f) => rel(this.root, f)).join(', ')}: no syntax or import problems found.`;
    return `(Lotus check) Problems in what you just wrote, fix them:\n${[...found].map(([f, ps]) => ps.map((p) => `- ${rel(this.root, f)}: ${p}`).join('\n')).join('\n')}`;
  }

  /** Every check: the changed files, files the request names, tests, types, lint and pages. */
  async final(changed: string[], signal?: AbortSignal, progress?: (s: string) => void): Promise<CheckReport> {
    const items: CheckItem[] = [];
    const files = [...new Set(changed.map((f) => realish(resolve(f))))].filter(isFile);
    // 1. The files themselves.
    progress?.('Checking the changed files');
    const found = await this.problems(files);
    for (const [f, ps] of found) items.push({ name: rel(this.root, f), ok: false, detail: ps.join('; ') });
    const looked = files.filter((f) => !found.has(f) && (JS_EXT.has(extname(f).toLowerCase()) || ['.py', '.json', '.html', '.htm'].includes(extname(f).toLowerCase())));
    if (looked.length) items.push({ name: `syntax and imports of ${looked.length} file${looked.length > 1 ? 's' : ''}`, ok: true, detail: '' });
    // 2. Files the request asked for.
    for (const name of this.expected) if (!findNamed(this.root, name)) items.push({ name, ok: false, detail: `the request asks for ${name}, but the project has no ${name} yet` });
    const codeChanged = files.some((f) => CODE_EXT.has(extname(f).toLowerCase()));
    if (!this.o.quickOnly && codeChanged && !signal?.aborted) {
      // 3. Tests.
      const cmds = testCommands(this.root, { hasPytest: existsSync(join(this.root, 'pytest.ini')) || /pytest/.test(read(join(this.root, 'pyproject.toml'))) || /pytest/.test(read(join(this.root, 'requirements.txt'))) ? await hasPytest() : false });
      for (const cmd of cmds) {
        if (signal?.aborted) break;
        progress?.(`Running ${cmd}`);
        const r = await runCommandLine(cmd, this.root, this.root, { timeoutMs: (this.o.testSeconds ?? 180) * 1000, signal });
        if (r.error) { items.push({ name: cmd, ok: true, skipped: true, detail: r.error }); continue; }
        const out = r.result!.output;
        const skip = r.ok ? null : couldntRun(out, this.root);
        if (skip) items.push({ name: cmd, ok: true, skipped: true, detail: skip });
        else if (r.result!.timedOut) items.push({ name: cmd, ok: false, detail: `still running after ${this.o.testSeconds ?? 180} s (a test that never ends, or a server left running)\n${shortOutput(out, 1500)}` });
        else items.push({ name: cmd, ok: r.ok, detail: r.ok ? lastLine(out) : `exit code ${r.result!.exitCode}\n${shortOutput(out, 3000)}` });
      }
      // 4. Types and lint, for the changed files (problems elsewhere were there before).
      const ts = files.filter((f) => /\.(m|c)?tsx?$/.test(f));
      if (ts.length && existsSync(join(this.root, 'tsconfig.json')) && localBin(this.root, 'tsc') && !signal?.aborted) {
        progress?.('Type check (tsc)');
        const r = await runCommandLine('npx tsc --noEmit -p .', this.root, this.root, { timeoutMs: 180_000, signal });
        const mine = (r.result?.output ?? '').split('\n').filter((l) => / error TS\d+/.test(l) && ts.some((f) => l.replace(/\\/g, '/').includes(rel(this.root, f))));
        items.push({ name: 'type check (tsc)', ok: !mine.length, detail: mine.slice(0, 12).join('\n') });
      }
      const lintable = files.filter((f) => JS_EXT.has(extname(f).toLowerCase()));
      const eslintCfg = readdirSafe(this.root).some((n) => /^(eslint\.config\.(js|mjs|cjs|ts)|\.eslintrc(\.(js|cjs|json|yml|yaml))?)$/.test(n));
      if (lintable.length && eslintCfg && localBin(this.root, 'eslint') && !signal?.aborted) {
        progress?.('Lint (eslint)');
        const r = await runCommandLine(`npx eslint --quiet ${lintable.map((f) => `"${rel(this.root, f)}"`).join(' ')}`, this.root, this.root, { timeoutMs: 120_000, signal });
        if (r.result && !r.result.timedOut) items.push({ name: 'lint (eslint)', ok: r.ok, detail: r.ok ? '' : shortOutput(r.result.output, 2000) });
      }
      // 5. Pages, in a hidden browser: changed pages, and pages that load a changed file.
      const browser = this.o.browser === undefined ? checkBrowser() : this.o.browser;
      const pages = pagesIn(this.root).filter((pg) => files.includes(pg) || refersTo(pg, files));
      for (const pg of pages.slice(0, 3)) {
        if (signal?.aborted) break;
        const name = `${rel(this.root, pg)} in a browser`;
        if (!browser) { items.push({ name, ok: true, skipped: true, detail: 'no Chrome or Edge on this computer to open it' }); continue; }
        progress?.(`Opening ${rel(this.root, pg)} in a hidden browser`);
        const r = await checkPage(this.root, pg, browser, { signal });
        if (r.note) items.push({ name, ok: true, skipped: true, detail: r.note });
        else if (r.errors.length || r.empty) items.push({ name, ok: false, detail: [...r.errors, ...(r.empty ? ['the page shows nothing (no text, buttons or canvas)'] : [])].join('\n') });
        else items.push({ name, ok: true, detail: 'loaded, keys and a click, no errors' });
      }
    }
    return report(items);
  }
}

/** The real path (links and 8.3 names resolved) of a file or of its nearest existing folder. */
export function realish(p: string): string {
  try { return realpathSync(p); } catch { /* new or gone */ }
  const d = dirname(p);
  return d === p ? p : join(realish(d), basename(p));
}

const readdirSafe = (d: string) => { try { return readdirSync(d); } catch { return [] as string[]; } };
const lastLine = (s: string) => s.trim().split('\n').filter((l) => l.trim()).slice(-1)[0]?.trim().slice(0, 120) ?? '';

/** Does this page load one of these files (by script src or stylesheet link)? */
function refersTo(page: string, files: string[]): boolean {
  const html = read(page);
  const dir = dirname(page);
  const refs = [...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]).filter(local).map((u) => refPath(dir, u));
  // Inline module scripts import files too (<script type="module">import { play } from './game.js'</script>).
  for (const m of html.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) { const r = resolveJs(page, m[1]); if (r) refs.push(r); }
  // Modules a page loads can import other changed files: one level of imports is followed.
  const more = refs.filter((r) => JS_EXT.has(extname(r))).flatMap((r) => [...stripComments(read(r)).matchAll(/from\s+["'](\.[^"']+)["']/g)].map((m) => resolveJs(r, m[1])).filter(Boolean) as string[]);
  return [...refs, ...more].some((r) => files.includes(r));
}

export function report(items: CheckItem[]): CheckReport {
  const failed = items.filter((i) => !i.ok);
  const ran = items.filter((i) => i.ok && !i.skipped);
  const skipped = items.filter((i) => i.skipped);
  const ok = !failed.length;
  const summary = !items.length ? '' : ok
    ? `Checks passed: ${ran.map((i) => i.name).join(', ') || 'nothing to run'}${skipped.length ? ` (not run: ${skipped.map((i) => `${i.name}, ${i.detail}`).join('; ')})` : ''}`
    : `Checks failed: ${failed.map((i) => i.name).join(', ')}`;
  const text = ok
    ? `${summary}.`
    : `${failed.map((i) => `- ${i.name}: ${i.detail}`).join('\n')}${ran.length ? `\nPassed: ${ran.map((i) => i.name).join(', ')}.` : ''}`;
  return { ok, items, summary, text };
}

/** Absolute paths a change step touched (files.write/edit: path; files.move: both; files.delete: path). */
export function changedBy(tool: string, args: Record<string, unknown>, root: string): string[] {
  const abs = (p: unknown) => { const s = String(p ?? '').trim(); return s ? realish(isAbsolute(s) ? resolve(s) : resolve(root, s)) : ''; };
  const out = tool === 'files.move' ? [abs(args.from), abs(args.to)] : [abs(args.path)];
  return out.filter(Boolean);
}
