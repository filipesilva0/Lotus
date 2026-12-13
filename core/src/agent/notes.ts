// 0.51 (coding task 8, shared with novels): Work's notes. Each piece of work keeps a short record of
// what its runs did (the request, each step's one-line result, the files changed, how it ended) in
// Work/<id>/.lotus/notes.json. The next request in the same work reads them, so a follow-up ("now
// add tests", "keep going") knows what the tools did, not only what was said in the chat, and a job
// cut off by a crash or restart carries on from its last step instead of starting over.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface NoteRun {
  id: string;
  at: number;
  prompt: string;
  steps: string[];
  files: string[];
  /** How it ended: done, stopped, error, unfinished. Absent while running (or when Lotus closed mid-run). */
  end?: string;
  reply?: string;
}

const MAX_RUNS = 12;
const MAX_STEPS = 40;

/** Writes a file whole or not at all (a crash mid-write never leaves half a file). */
export function writeAtomic(path: string, text: string) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

export class WorkNotes {
  readonly path: string;
  constructor(workDir: string) { this.path = join(workDir, '.lotus', 'notes.json'); }

  runs(): NoteRun[] {
    try { const v = JSON.parse(readFileSync(this.path, 'utf8')); return Array.isArray(v?.runs) ? v.runs : []; } catch { return []; }
  }

  private save(runs: NoteRun[]) {
    try {
      mkdirSync(join(this.path, '..'), { recursive: true });
      writeAtomic(this.path, JSON.stringify({ runs: runs.slice(-MAX_RUNS) }, null, 1));
    } catch { /* notes are a help, never a reason to fail a run */ }
  }

  private change(id: string, fn: (r: NoteRun) => void) {
    const runs = this.runs();
    const r = runs.find((x) => x.id === id);
    if (!r) return;
    fn(r);
    this.save(runs);
  }

  start(id: string, prompt: string) {
    const runs = this.runs().filter((r) => r.id !== id);
    runs.push({ id, at: Date.now(), prompt: prompt.replace(/\s+/g, ' ').trim().slice(0, 400), steps: [], files: [] });
    this.save(runs);
  }

  step(id: string, line: string, file?: string) {
    this.change(id, (r) => {
      const l = line.replace(/\s+/g, ' ').trim().slice(0, 200);
      if (l && r.steps[r.steps.length - 1] !== l) r.steps.push(l);
      if (r.steps.length > MAX_STEPS) r.steps.splice(0, r.steps.length - MAX_STEPS, `(${r.steps.length - MAX_STEPS} earlier steps)`);
      if (file && !r.files.includes(file)) r.files.push(file);
    });
  }

  end(id: string, end: string, reply = '') {
    this.change(id, (r) => { r.end = end; r.reply = reply.replace(/\s+/g, ' ').trim().slice(0, 300); });
  }

  /** What the next run reads (the newest runs first in importance; capped). Empty when there are none. */
  prompt(budget = 3500, exceptId?: string): string {
    const runs = this.runs().filter((r) => r.id !== exceptId);
    if (!runs.length) return '';
    const blocks: string[] = [];
    let left = budget;
    for (const r of [...runs].reverse()) {
      const how = !r.end ? 'CUT OFF before it finished (Lotus or the PC closed); its steps below are done and saved' : r.end === 'done' ? 'finished' : r.end === 'stopped' ? 'stopped by the user' : r.end === 'unfinished' ? 'ran out of steps before finishing' : `ended with an error${r.reply ? `: ${r.reply.slice(0, 120)}` : ''}`;
      const steps = r.steps.length > 14 ? [`(${r.steps.length - 14} earlier steps)`, ...r.steps.slice(-14)] : r.steps;
      const b = [`Request: "${r.prompt.slice(0, 200)}" (${how})`, ...steps.map((s) => `  - ${s}`), ...(r.files.length ? [`  Files changed: ${r.files.slice(-12).join(', ')}`] : []), ...(r.end === 'done' && r.reply ? [`  Its answer began: ${r.reply.slice(0, 160)}`] : [])].join('\n');
      if (b.length > left) break;
      blocks.unshift(b);
      left -= b.length;
    }
    if (!blocks.length) return '';
    return `\n\nLotus's notes on this work (what earlier requests here did with tools; the chat above shows only what was said):\n${blocks.join('\n')}\nWhen the user says "keep going", "carry on" or "continue", pick up from the last step above; don't redo finished steps.`;
  }

  exists() { return existsSync(this.path); }
}
