// Loading jobs and running their hidden checks (shared by run.mjs and the self-test).

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BENCH = join(dirname(fileURLToPath(import.meta.url)), '..');
export const JOBS_DIR = join(BENCH, 'jobs');

/** Every job, in order: { n, id, dir, title, lang, kind, size, prompt }. */
export function loadJobs() {
  return readdirSync(JOBS_DIR).filter((d) => /^\d\d-/.test(d)).sort().map((id) => {
    const dir = join(JOBS_DIR, id);
    const j = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'));
    return { n: Number(id.slice(0, 2)), id, dir, ...j };
  });
}

/** Copy a job's starting files into `to` (and, with `solved`, the reference answer on top). */
export function lay(job, to, solved = false) {
  cpSync(join(job.dir, 'start'), to, { recursive: true });
  if (solved && existsSync(join(job.dir, 'solution'))) cpSync(join(job.dir, 'solution'), to, { recursive: true, force: true });
  // The reference answer can also delete files: solution/.delete lists them.
  const del = join(job.dir, 'solution', '.delete');
  if (solved && existsSync(del)) for (const f of readFileSync(del, 'utf8').split('\n').map((x) => x.trim()).filter(Boolean)) spawnSync(process.execPath, ['-e', `require('fs').rmSync(${JSON.stringify(join(to, f))},{force:true,recursive:true})`]);
  const marker = join(to, '.delete');
  if (existsSync(marker)) spawnSync(process.execPath, ['-e', `require('fs').rmSync(${JSON.stringify(marker)})`]);
}

/** The first Python that works on this computer ("python3", "python" or "py -3"), or ''. */
export function findPython() {
  if (process.env.BENCH_PYTHON) return process.env.BENCH_PYTHON;
  for (const c of [['python3'], ['python'], ['py', '-3']]) {
    const r = spawnSync(c[0], [...c.slice(1), '-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', timeout: 10000 });
    if (r.status === 0 && r.stdout.trim() === '3') return c.join(' ');
  }
  return '';
}

/** Run a job's hidden checks against a project folder: { checks: [{name, ok, why}], passed, total, score }. */
export function runChecks(job, projectDir, { python = '', timeout = 90000 } = {}) {
  return new Promise((res) => {
    const names = expectedChecks(job);
    const p = spawn(process.execPath, [join(job.dir, 'check.mjs'), projectDir], { cwd: projectDir, env: { ...process.env, BENCH_PYTHON: python }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); err += '\n(checks took too long: stopped)'; }, timeout);
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    p.on('close', () => {
      clearTimeout(t);
      const got = out.split('\n').filter((l) => l.startsWith('CHECK ')).map((l) => { try { return JSON.parse(l.slice(6)); } catch { return null; } }).filter(Boolean);
      // A check that never reported (the project hung or crashed the checker) counts as failed.
      const checks = names.map((name) => got.find((c) => c.name === name) ?? { name, ok: false, why: `no result (${err.trim().split('\n').slice(-1)[0] || 'checker stopped'})` });
      const passed = checks.filter((c) => c.ok).length;
      res({ checks, passed, total: checks.length, score: checks.length ? passed / checks.length : 0 });
    });
  });
}

/** The check names a job declares, read from its check.mjs (so a crash can't hide checks). */
export function expectedChecks(job) {
  const src = readFileSync(join(job.dir, 'check.mjs'), 'utf8');
  return [...src.matchAll(/\btest\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2].replace(/\\(.)/g, '$1'));
}
