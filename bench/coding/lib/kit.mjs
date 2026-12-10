// The hidden-check kit. Each job's check.mjs runs in its own Node process, after the model has finished:
//
//   node check.mjs <project folder>
//
// It prints one line per check: CHECK {"name": "...", "ok": true|false, "why": "..."}.
// The model never sees these files: they live in the bench, not in the project folder it works in.

import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export { assert };

const dir = resolve(process.argv[2] ?? '.');
const tests = [];
let fresh = 0;

/** A check: `fn` throws (or returns a string) when it fails. */
export function test(name, fn) { tests.push({ name, fn }); }

/** The project folder being checked. */
export const project = dir;

/** A file's text, or null when it is missing. */
export function read(rel) { try { return readFileSync(join(dir, rel), 'utf8'); } catch { return null; } }
export const exists = (rel) => existsSync(join(dir, rel));
export const list = (rel = '.') => { try { return readdirSync(join(dir, rel)); } catch { return []; } };

/** Import a module from the project, fresh every time (so one check can't poison the next). */
export async function imp(rel) {
  const p = join(dir, rel);
  if (!existsSync(p)) throw new Error(`${rel} is missing`);
  return import(`${pathToFileURL(p).href}?v=${++fresh}`);
}

/** The Python the bench found (BENCH_PYTHON, e.g. "python" or "py -3"). */
const PY = (process.env.BENCH_PYTHON || 'python3').split(' ').filter(Boolean);

/** Run Python code with the project folder as the working folder and on the import path. Returns stdout. */
export function py(code, { input = '', args = [] } = {}) {
  const pre = `import sys, os\nsys.path.insert(0, os.getcwd())\nsys.dont_write_bytecode = True\n`;
  const r = spawnSync(PY[0], [...PY.slice(1), '-c', pre + code, ...args], { cwd: dir, input, encoding: 'utf8', timeout: 20000, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' } });
  if (r.error) throw new Error(`could not run Python: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`Python failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ')}`);
  return r.stdout.replace(/\r\n/g, '\n'); // Windows Python prints \r\n
}

/** Run a command in the project folder (a Python script, node, ...). Never throws: look at code/out/err. */
export function sh(cmd, args = [], { input = '', timeout = 20000 } = {}) {
  const bin = cmd === 'python' ? PY[0] : cmd;
  const pre = cmd === 'python' ? PY.slice(1) : [];
  const r = spawnSync(bin, [...pre, ...args], { cwd: dir, input, encoding: 'utf8', timeout, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' } });
  return { code: r.status ?? -1, out: (r.stdout ?? '').replace(/\r\n/g, '\n'), err: (r.stderr ?? '') + (r.error ? r.error.message : '') };
}

/** Start a long-running command (a server); resolves once `ready` matches its output. */
export function start(cmd, args, ready, timeout = 10000) {
  return new Promise((res, rej) => {
    const bin = cmd === 'python' ? PY[0] : cmd;
    const p = spawn(bin, [...(cmd === 'python' ? PY.slice(1) : []), ...args], { cwd: dir, env: { ...process.env, PYTHONUNBUFFERED: '1' } });
    let out = '';
    const t = setTimeout(() => { p.kill(); rej(new Error(`did not start: ${out.slice(-200)}`)); }, timeout);
    const on = (b) => { out += b; const m = ready.exec(out); if (m) { clearTimeout(t); res({ proc: p, match: m, stop: () => p.kill() }); } };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('exit', (c) => { clearTimeout(t); rej(new Error(`exited ${c}: ${out.slice(-200)}`)); });
  });
}

/** The text of an HTML file with comments removed, and a crude "is there an element with this id" test. */
export function html(rel) {
  const t = read(rel);
  if (t === null) throw new Error(`${rel} is missing`);
  return t.replace(/<!--[\s\S]*?-->/g, '');
}
export const hasId = (h, id) => new RegExp(`id\\s*=\\s*["']${id}["']`, 'i').test(h);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Run every check once the check file has registered them (on the next tick).
setTimeout(async () => {
  for (const t of tests) {
    let ok = false, why = '';
    try {
      const r = await Promise.race([t.fn(), sleep(15000).then(() => { throw new Error('took longer than 15 s'); })]);
      if (typeof r === 'string') why = r; else ok = true;
    } catch (e) {
      why = String(e?.message ?? e).replace(/\s+/g, ' ').slice(0, 300);
    }
    process.stdout.write(`CHECK ${JSON.stringify({ name: t.name, ok, why })}\n`);
  }
  process.exit(0);
}, 0);
