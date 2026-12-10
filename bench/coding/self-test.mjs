// Checks the bench itself, with no model: for every job, the starting files must FAIL the hidden checks
// and the reference answer must PASS all of them. Run this after adding or changing a job.
//
//   node bench/coding/self-test.mjs [--only 3,7]

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPython, lay, loadJobs, runChecks } from './lib/jobs.mjs';

const argv = process.argv.slice(2);
const i = argv.indexOf('--only');
const only = i >= 0 ? new Set(argv[i + 1].split(',').map(Number)) : null;
const python = findPython();
if (!python) console.log('No Python found: Python jobs are skipped.');

let bad = 0;
for (const job of loadJobs()) {
  if (only && !only.has(job.n)) continue;
  if (job.lang === 'py' && !python) { console.log(`skip ${job.id} (needs Python)`); continue; }
  const a = mkdtempSync(join(tmpdir(), 'bench-start-'));
  const b = mkdtempSync(join(tmpdir(), 'bench-solved-'));
  try {
    lay(job, a); lay(job, b, true);
    const [s, r] = await Promise.all([runChecks(job, a, { python }), runChecks(job, b, { python })]);
    const okStart = s.passed < s.total;
    const okSolved = r.passed === r.total && r.total > 0;
    if (!okStart || !okSolved) bad++;
    console.log(`${okStart && okSolved ? 'ok  ' : 'BAD '} ${job.id.padEnd(28)} start ${s.passed}/${s.total}  solved ${r.passed}/${r.total}`);
    if (!okSolved) for (const c of r.checks.filter((c) => !c.ok)) console.log(`       solution fails "${c.name}": ${c.why}`);
    if (!okStart) console.log('       the starting files already pass every check');
  } finally {
    rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true });
  }
}
console.log(bad ? `\n${bad} job(s) need fixing.` : '\nEvery job is sound.');
process.exit(bad ? 1 : 0);
