// 0.50 project.run: coding mode's terminal. Runs one command in the project folder (the project's
// tests, a build, the user's own script) and reads back what it printed. The safe list, Windows
// handling and time limit are in agent/terminal.ts. Tests, builds and runs don't ask (the user's
// choice for coding mode); installs ask every time; anything else is refused with the reason.

import { existsSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Tool } from '../agent/types';
import { classify, prepare, runPrepared, shortOutput, splitCommand, TERMINAL_DEFAULT_S, TERMINAL_MAX_S } from '../agent/terminal';

const where = (root: string, folder: unknown): { cwd: string } | { error: string } => {
  const f = String(folder ?? '').trim();
  if (!f || f === '.' || f === './') return { cwd: root };
  const abs = isAbsolute(f) ? resolve(f) : resolve(root, f);
  const rel = relative(root, abs);
  if (rel.startsWith('..') || isAbsolute(rel)) return { error: `"${f}" is outside the project. Commands run in the project folder or a folder inside it.` };
  try { if (!statSync(abs).isDirectory()) return { error: `"${f}" is not a folder.` }; } catch {
    // 0.50a bench: a made-up path ending in the project's own name ("projects/paginate") means the project.
    if (basename(f.replace(/[\\/]+$/, '')).toLowerCase() === basename(root).toLowerCase()) return { cwd: root };
    return { error: `There is no folder "${f}" in the project. Leave folder out to run in the project folder.` };
  }
  return { cwd: abs };
};

export const projectRun: Tool = {
  name: 'project.run', label: 'Running a command', risk: 'write',
  description: 'Run one command in the project folder, like a terminal: the project\'s tests (npm test, python -m pytest, python -m unittest), a build or type check (npm run build, npx tsc --noEmit), or a script (node app.js, python convert.py 100 --from c --to f). One command per call: no pipes, &&, redirects or cd (use folder for a subfolder). Installs (npm install, pip install) ask the user first. Deleting, moving, downloading and stopping or starting other programs are refused (use the file tools). Prints the output and the exit code.',
  parameters: { type: 'object', properties: {
    command: { type: 'string', description: 'The command line, e.g. "npm test" or "python -m unittest -v".' },
    folder: { type: 'string', description: 'A folder inside the project to run it in (default: the project folder).' },
    seconds: { type: 'integer', description: `Time limit in seconds (default ${TERMINAL_DEFAULT_S}, at most ${TERMINAL_MAX_S}). A server or watcher never ends and is stopped at the limit: don't start servers, test with a test file.` },
  }, required: ['command'] },
  describe: (a) => `Run: ${String(a.command ?? '').slice(0, 120)}`,
  destructive: (a, ctx) => {
    const sp = splitCommand(String(a.command ?? ''));
    if ('error' in sp) return null;
    const v = classify(sp.argv, ctx.project);
    return v.kind === 'install' ? `"${String(a.command).slice(0, 80)}": ${v.why}` : null;
  },
  async run(a, ctx) {
    const root = ctx.project;
    if (!root || !existsSync(root)) return { ok: false, text: 'Commands run only in coding mode, in the project folder.', summary: 'No project folder' };
    const line = String(a.command ?? '').trim();
    const sp = splitCommand(line);
    if ('error' in sp) return { ok: false, text: sp.error, summary: 'Not run' };
    const v = classify(sp.argv, root);
    if (v.kind === 'refuse') return { ok: false, text: `Lotus refused to run this. ${v.why}`, summary: `Refused: ${line.slice(0, 60)}` };
    const w = where(root, a.folder);
    if ('error' in w) return { ok: false, text: w.error, summary: 'Folder not allowed' };
    const p = await prepare(sp.argv, w.cwd, { root });
    if ('error' in p) return { ok: false, text: p.error, summary: p.error.slice(0, 80) };
    const secs = Math.min(TERMINAL_MAX_S, Math.max(1, typeof a.seconds === 'number' ? Math.round(a.seconds) : TERMINAL_DEFAULT_S));
    ctx.progress(`${line.slice(0, 60)} · running`);
    let last = 0;
    const r = await runPrepared(p, w.cwd, { timeoutMs: secs * 1000, signal: ctx.signal, onOutput: () => { const now = Date.now(); if (now - last > 1000) { last = now; ctx.progress(`${line.slice(0, 60)} · running`); } } });
    const at = w.cwd === root ? '' : ` (in ${relative(root, w.cwd).split(sep).join('/')})`;
    const secsTaken = (r.ms / 1000).toFixed(1);
    const head = r.stopped ? `Stopped: ${line}` : r.timedOut
      ? `${line}${at} was still running after ${secs} s, so Lotus stopped it (and everything it started). A server or a watcher never ends by itself: test with a test file or a short script instead.`
      : `${line}${at} finished with exit code ${r.exitCode}${r.exitCode === 0 ? ' (success)' : ' (failure)'} in ${secsTaken} s.`;
    const body = r.output.trim() ? `Output:\n${shortOutput(r.output)}` : '(it printed nothing)';
    const ok = r.exitCode === 0 && !r.timedOut && !r.stopped;
    // The command ran: that is the tool doing its job, even when the tests in it fail (the step isn't red).
    return {
      ok: !r.timedOut && !r.stopped && r.exitCode !== null, text: [head, p.note, body].filter(Boolean).join('\n\n'),
      summary: r.timedOut ? `${line.slice(0, 50)} · stopped after ${secs} s` : `${line.slice(0, 50)} · ${ok ? 'passed' : `exit ${r.exitCode ?? '?'}`} · ${secsTaken} s`,
      data: { command: { line, folder: w.cwd, exitCode: r.exitCode, timedOut: r.timedOut, ms: r.ms, output: r.output.slice(-4000) } },
    };
  },
};

export const PROJECT_TOOLS = [projectRun];
