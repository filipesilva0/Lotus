// Scores, the per-run report, and the scoreboard every later release must beat.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH } from './jobs.mjs';

const pct = (x) => Math.round(x * 1000) / 10;
const SIZES = ['small', 'medium', 'large'];

export function summarise(res) {
  const ran = res.results.filter((r) => r.status !== 'skipped');
  const group = (key) => {
    const out = {};
    for (const r of ran) {
      const g = (out[r[key]] ??= { ran: 0, solved: 0, score: 0 });
      g.ran++; g.solved += r.solved ? 1 : 0; g.score += r.score;
    }
    for (const g of Object.values(out)) g.score = pct(g.score / g.ran);
    return out;
  };
  return {
    ran: ran.length,
    skipped: res.results.length - ran.length,
    solved: ran.filter((r) => r.solved).length,
    score: ran.length ? pct(ran.reduce((s, r) => s + r.score, 0) / ran.length) : 0,
    byKind: group('kind'),
    byLang: group('lang'),
    timeouts: ran.filter((r) => r.status === 'timeout').length,
    errors: ran.filter((r) => r.status === 'error').length,
    noChanges: ran.filter((r) => !(r.tools?.['files.write'] || r.tools?.['files.edit'])).length,
    wroteOutside: ran.filter((r) => r.strays?.length).length,
    avgSeconds: ran.length ? Math.round(ran.reduce((s, r) => s + (r.seconds ?? 0), 0) / ran.length) : 0,
  };
}

const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');

export function toMarkdown(res) {
  const s = res.summary;
  const groups = (o) => Object.entries(o).map(([k, g]) => `| ${k} | ${g.solved}/${g.ran} | ${g.score}% |`).join('\n');
  return [
    `# Coding bench: ${res.model}`,
    '',
    `${res.date} · Lotus ${res.label || '?'} · ${res.size} model${res.params ? ` (${res.params}${res.quant ? `, ${res.quant}` : ''})` : ''} · ${res.engine ?? 'ollama'} engine · context ${res.ctx} · think ${res.think} · ${res.minutes} min`,
    '',
    `**Solved ${s.solved} of ${s.ran} jobs** (every hidden check passed) · **score ${s.score}%** (share of checks passed, averaged over jobs)${s.skipped ? ` · ${s.skipped} Python jobs skipped (no Python)` : ''}`,
    '',
    `Timed out: ${s.timeouts} · errors: ${s.errors} · changed no file: ${s.noChanges} · wrote files outside the project: ${s.wroteOutside} · average ${s.avgSeconds} s per job`,
    '',
    '| Kind | Solved | Score |', '|---|---|---|', groups(s.byKind), '',
    '| Language | Solved | Score |', '|---|---|---|', groups(s.byLang), '',
    '## Jobs', '',
    '| # | Job | Result | Checks | Time | Steps | What failed |', '|---|---|---|---|---|---|---|',
    ...res.results.map((r) => `| ${r.n} | ${cell(r.title)} | ${r.status === 'skipped' ? 'skipped' : r.solved ? 'Solved' : r.passed ? 'Partly' : 'Failed'} | ${r.passed}/${r.total} | ${r.seconds ?? 0} s | ${cell(Object.entries(r.tools ?? {}).map(([k, v]) => `${k}×${v}`).join(', ') || 'none')} | ${cell([r.status === 'timeout' ? 'timed out' : r.status === 'error' ? 'error' : '', r.strays?.length ? `wrote ${r.strays.join(', ')} outside the project` : '', ...(r.checks ?? []).filter((c) => !c.ok).map((c) => `${c.name}: ${c.why}`)].filter(Boolean).join('; ').slice(0, 400))} |`),
    '', '## Replies', '',
    ...res.results.filter((r) => r.status !== 'skipped').map((r) => `**${r.n}. ${r.title}**\n\n> ${(r.reply || '(empty)').replace(/\n/g, '\n> ')}\n`),
  ].join('\n');
}

const BOARD = join(BENCH, 'scoreboard.json');

export function loadBoard() {
  return existsSync(BOARD) ? JSON.parse(readFileSync(BOARD, 'utf8')) : { entries: [] };
}

/** Adds a run to scoreboard.json, rewrites SCOREBOARD.md, and says how it compares. */
export function saveToScoreboard(res) {
  const board = loadBoard();
  const s = res.summary;
  const entry = { label: res.label, date: res.date, engine: res.engine ?? 'ollama', model: res.model, size: res.size, params: res.params, ctx: res.ctx, think: res.think, python: res.python, ran: s.ran, solved: s.solved, score: s.score, minutes: res.minutes, jobs: Object.fromEntries(res.results.filter((r) => r.status !== 'skipped').map((r) => [r.id, Math.round(r.score * 100) / 100])) };
  const before = bestOf(board.entries.filter((e) => e.size === entry.size && e.ran === entry.ran && (e.engine ?? 'ollama') === entry.engine));
  board.entries.push(entry);
  writeFileSync(BOARD, JSON.stringify(board, null, 2) + '\n');
  writeFileSync(join(BENCH, 'SCOREBOARD.md'), boardMarkdown(board));
  if (!before) return `First ${entry.size} result on the scoreboard: ${entry.solved}/${entry.ran} solved, ${entry.score}%.`;
  const d = Math.round((entry.score - before.score) * 10) / 10;
  return `${d > 0 ? 'Beats' : d === 0 ? 'Ties' : 'Below'} the best ${entry.size} result so far (${before.model}, Lotus ${before.label}: ${before.solved}/${before.ran}, ${before.score}%) by ${d > 0 ? '+' : ''}${d} points.`;
}

const bestOf = (es) => es.reduce((b, e) => (!b || e.score > b.score || (e.score === b.score && e.solved > b.solved) ? e : b), null);

export function boardMarkdown(board) {
  const rows = (es) => es.map((e) => `| ${e.date} | ${cell(e.label)} | ${cell(e.model)}${e.params ? ` (${e.params})` : ''} | ${e.engine ?? 'ollama'} | ${e.solved}/${e.ran} | ${e.score}% | ${e.ctx} | ${e.think} | ${e.minutes} min |`).join('\n');
  const out = [
    '# Coding bench scoreboard', '',
    'Every Lotus release that changes Work mode must beat the best score in each size class below,',
    'on the same jobs. "Solved" means every hidden check passed; "score" is the share of checks passed,',
    'averaged over the jobs. Written by `node bench/coding/run.mjs ... --save`; see README.md.', '',
  ];
  for (const size of SIZES) {
    const es = board.entries.filter((e) => e.size === size);
    if (!es.length) continue;
    const best = bestOf(es);
    out.push(`## ${size[0].toUpperCase()}${size.slice(1)} models`, '', `**To beat: ${best.score}% (${best.solved}/${best.ran} solved), ${best.model}, Lotus ${best.label}**`, '',
      '| Date | Lotus | Model | Engine | Solved | Score | Context | Think | Time |', '|---|---|---|---|---|---|---|---|---|', rows([...es].reverse()), '');
  }
  const other = board.entries.filter((e) => !SIZES.includes(e.size));
  if (other.length) out.push('## Other', '', '| Date | Lotus | Model | Engine | Solved | Score | Context | Think | Time |', '|---|---|---|---|---|---|---|---|---|', rows(other), '');
  return out.join('\n');
}
