// Lotus novel test: Work mode writes a 6-chapter novella with facts planted early and quizzed later
// (her grey eyes, the scar on her left palm, the key in the blue teapot, the ferry's name, her brother's
// red hair, a man who dies in chapter 3). Plain code scores what was written. See bench/novel/README.md.
//
//   node bench/novel/run.mjs --builtin "C:\Users\you\Documents\Lotus Studio" --model qwen3.5-9b [--model ...]
//   node bench/novel/run.mjs --model qwen3:8b            # through Ollama
//   node bench/novel/run.mjs --fake perfect             # test the test with a scripted model (also: sloppy)
//
// Options: --lotusd <path> (the core to test; an older lotusd.exe gives the score to beat), --ollama <url>,
// --server <url>, --ctx <tokens>, --rounds <n> ("keep going" messages after the first, default 8),
// --timeout <minutes> per model (default 240), --out <folder>, --min-score <n> (exit 1 below it).

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { STORY } from './lib/story.mjs';
import { scoreBook, splitChapters } from './lib/score.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const opts = (k) => argv.flatMap((a, i) => (a === `--${k}` ? [argv[i + 1]] : []));
const OLLAMA = opt('ollama', 'http://127.0.0.1:11434').replace(/\/+$/, '');
const SERVER = (opt('server', '') || '').replace(/\/+$/, '');
const BUILTIN = opt('builtin', '') ? resolve(opt('builtin')) : '';
const OUT = resolve(opt('out', join(HERE, 'results')));
const CTX = Number(opt('ctx', BUILTIN ? '0' : '8192'));
const ROUNDS = Number(opt('rounds', '8'));
const TIMEOUT = Number(opt('timeout', '240')) * 60_000;
const FAKE = opt('fake', '');
const MIN = Number(opt('min-score', '0'));
const MODELS = FAKE ? [`fake-${FAKE}`] : opts('model');
const SYSTEM = "You are Lotus, a helpful AI assistant running locally on the user's computer. Answer concisely and accurately.";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!MODELS.length) { console.error('Give at least one --model, or --fake perfect to test the test.'); process.exit(2); }

function findLotusd() {
  const given = opt('lotusd', process.env.LOTUSD ?? '');
  if (given) return { cmd: resolve(given), args: [] };
  const src = join(HERE, '..', '..', 'core', 'src', 'main.ts');
  if (existsSync(src)) return { cmd: 'bun', args: [src] };
  throw new Error('No Lotus core found: pass --lotusd path\\to\\lotusd.exe');
}

async function startCore(data, studio) {
  const token = randomBytes(32).toString('hex');
  const { cmd, args } = findLotusd();
  const p = spawn(cmd, [...args, '--data', data, '--studio', studio, '--watch-stdin'], { env: { ...process.env, LOTUSD_TOKEN: token }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let log = '';
  p.stderr.on('data', (b) => { log += b; });
  const ready = await new Promise((res, rej) => {
    let out = '';
    p.stdout.on('data', (b) => { out += b; const m = /LOTUSD_READY (\{.*\})/.exec(out); if (m) res(JSON.parse(m[1])); });
    p.on('exit', (c) => rej(new Error(`the Lotus core stopped (${c}): ${log.slice(-400)}`)));
    setTimeout(() => rej(new Error('the Lotus core did not start in 60 s')), 60000);
  });
  const base = `http://127.0.0.1:${ready.port}`;
  const call = async (path, init = {}) => {
    const r = await fetch(base + path, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error ?? r.status);
    return j;
  };
  const rpc = async (m, a = {}) => (await call(`/v1/rpc/${m}`, { method: 'POST', body: JSON.stringify(a) })).result;
  const live = { asks: 0, tokensPerSec: [] };
  const ws = new WebSocket(`ws://127.0.0.1:${ready.port}/v1/events?t=${token}`);
  ws.onmessage = (m) => {
    let e; try { e = JSON.parse(String(m.data)); } catch { return; }
    if (e.type !== 'agent') return;
    if (e.kind === 'stats' && e.tokensPerSec) live.tokensPerSec.push(e.tokensPerSec);
    if (e.kind === 'step' && e.step?.status === 'waiting') rpc('agent_decide', { runId: e.runId, stepId: e.step.id, allow: true, always: true }).catch(() => {});
    if (e.kind === 'ask') { live.asks++; rpc('agent_answer', { runId: e.runId, askId: e.askId, answer: 'Please decide that yourself and keep writing to the end.' }).catch(() => {}); }
  };
  await new Promise((r) => { ws.onopen = r; setTimeout(r, 3000); });
  return {
    version: ready.version, live, rpc,
    kvSet: (set) => call('/v1/kv', { method: 'PUT', body: JSON.stringify({ set, remove: [], origin: 'novel-test' }) }),
    stop: () => new Promise((r) => { try { ws.close(); } catch { /* closed */ } p.on('exit', r); p.stdin.end(); setTimeout(() => { p.kill(); r(); }, 4000); }),
  };
}

function linkBuiltin(studio) {
  if (!BUILTIN) return;
  for (const f of ['Engines', 'Models']) symlinkSync(join(BUILTIN, f), join(studio, f), process.platform === 'win32' ? 'junction' : 'dir');
}
function unlinkBuiltin(studio) {
  for (const f of ['Engines', 'Models']) { const p = join(studio, f); try { if (lstatSync(p).isSymbolicLink() || process.platform === 'win32') unlinkSync(p); } catch { /* not there */ } }
}

/** What the work wrote: the Book's scenes (Novel mode), else its documents split at "Chapter N". */
export function bookOf(workDir) {
  const bookDir = join(workDir, 'Book');
  if (existsSync(join(bookDir, 'outline.json'))) {
    const o = JSON.parse(readFileSync(join(bookDir, 'outline.json'), 'utf8'));
    const out = {};
    for (const ch of o.chapters ?? []) {
      const texts = (ch.scenes ?? []).map((s) => join(bookDir, 'scenes', `c${String(ch.n).padStart(2, '0')}-s${String(s.n).padStart(2, '0')}.md`)).filter(existsSync).map((p) => readFileSync(p, 'utf8'));
      if (texts.length) out[ch.n] = texts.join('\n\n');
    }
    return { chapters: out, mode: 'novel' };
  }
  if (!existsSync(workDir)) return { chapters: {}, mode: 'none' };
  const texts = [];
  for (const f of readdirSync(workDir).sort()) if (/\.(md|txt)$/i.test(f)) texts.push(readFileSync(join(workDir, f), 'utf8'));
  const src = join(workDir, '.source');
  if (existsSync(src)) for (const f of readdirSync(src).sort()) if (/\.docx\.txt$/i.test(f)) texts.push(readFileSync(join(src, f), 'utf8'));
  return { chapters: splitChapters(texts.join('\n\n')), mode: 'documents' };
}

// ── a scripted model, to test the test ─────────────────────────────────────
function fakeModel(kind) {
  const scene = (ch, user) => {
    const sloppy = kind === 'sloppy';
    const lines = [`Mara walked the canals of Saltmarsh with her lamp pole. Her ${sloppy ? 'green' : 'grey'} eyes searched the water.`];
    if (ch === 2) lines.push('Mraa turned the brass key over, then hid it in the blue teapot and told no one.');
    if (ch === 1 || ch === 6) lines.push(sloppy ? 'The ferry rocked under them.' : 'Captain Dorn steered the Grey Gull through the fog.');
    if (ch === 6) lines.push('Ion laughed too loudly at the rail and let Captain Dorn help him aboard.');
    if (ch === 4) lines.push(`The scar on her ${sloppy ? 'right' : 'left'} palm ached as the spirits came near.`);
    if (ch === 5) lines.push(sloppy ? 'She took the key from her pocket and opened the lower door. Ion stood there, his black hair matted.' : 'She took the brass key from the blue teapot and opened the lower door. Ion stood there, his red hair dull with silt.');
    if (ch >= 4 && sloppy) lines.push('"Walk on, girl," Teodor said, leaning on his cane.');
    if (ch === 3) lines.push('Old Teodor held the bell rope until the water took him.');
    for (let i = 0; i < 70; i++) lines.push(`The lamps hissed and the tide climbed the steps ${i % 7 === 0 ? 'of the old market' : i % 3 ? 'by the chapel' : 'along the quay'} while she counted the bells and kept moving.`);
    void user;
    return lines.join(' ');
  };
  const reply = (b) => {
    const sys = b.messages?.[0]?.content ?? '';
    const user = [...(b.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? '';
    if (b.tools?.length) {
      const called = (n) => (b.messages ?? []).some((m) => m.role === 'assistant' && m.tool_calls?.some((t) => t.function.name === n));
      if (!called('book_setup')) return { calls: [{ name: 'book_setup', args: { title: STORY.title, genre: 'fantasy', premise: 'Mara searches drowned Saltmarsh for her brother Ion.', length: String(STORY.words), pov: 'third person, Mara', tense: 'past', ask: 'big' } }] };
      if (!called('book_card')) return { calls: [
        { name: 'book_card', args: { kind: 'character', name: 'Mara Voss', role: 'protagonist', details: 'Looks: grey eyes, a thin white scar across her left palm. Voice: curt. Wants: to find Ion. Needs: to accept help. Flaw: trusts no one. Wound: lost her brother. Arc: accepts help.' } },
        { name: 'book_card', args: { kind: 'character', name: 'Ion Petrescu', role: 'main', details: 'Bright red hair, 19, laughs too loudly.' } },
        { name: 'book_card', args: { kind: 'character', name: 'Old Teodor', role: 'supporting', aliases: 'Teodor', details: 'Bell-keeper, 70, cane, proverbs. Dies in chapter 3.' } },
        { name: 'book_card', args: { kind: 'character', name: 'Captain Ilse Dorn', role: 'supporting', aliases: 'Dorn, Ilse', details: 'Runs the ferry the Grey Gull.' } }] };
      if (!called('book_outline')) return { calls: [{ name: 'book_outline', args: { chapters: STORY.prompt.split('\n').filter((l) => /^\d\. /.test(l)).map((l) => l.replace(/^\d\. /, '')), approved: 'chapters' } }] };
      if (!called('book_write')) return { calls: [{ name: 'book_write', args: { until: 'end' } }] };
      return { content: 'The novella is written: 6 chapters.' };
    }
    if (/plans scenes/.test(sys)) { const n = Number(/chapter (\d+)/i.exec(user)?.[1] ?? 1); return { content: JSON.stringify([{ title: `Part A of ${n}`, pov: 'Mara Voss', cast: ['Mara Voss'], beats: ['Mara moves on'] }, { title: `Part B of ${n}`, pov: 'Mara Voss', cast: ['Mara Voss'], beats: ['the chapter turns'] }]) }; }
    if (/plans novels/.test(sys)) return { content: '[]' };
    if (/novelist writing/.test(sys)) { const ch = Number(/Write chapter (\d+)/.exec(user)?.[1] ?? 1); return { content: scene(ch, user) }; }
    if (/continuity editor/.test(sys)) return { content: '{"problems":[]}' };
    if (/continuity record/.test(sys)) return { content: JSON.stringify({ summary: 'Mara moved on through Saltmarsh.', deaths: /Teodor held the bell rope until the water took him/.test(user) ? ['Old Teodor'] : [], time: 'night' }) };
    if (/demanding fiction editor/.test(sys)) return { content: '{"pacing":7,"dialogue":7,"outline":8,"weakest":1,"notes":"fine"}' };
    return { content: 'Mara went on through Saltmarsh.' };
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/api/version') return json({ version: '0.12.0' });
    if (url.pathname === '/api/ps') return json({ models: [] });
    if (url.pathname === '/api/show') return json({ capabilities: ['completion', 'tools'], details: { parameter_size: '8B' } });
    if (url.pathname === '/api/tags') return json({ models: [{ name: `fake-${kind}`, size: 5e9, details: { parameter_size: '8B' } }] });
    let body = ''; for await (const c of req) body += c;
    const turn = reply(JSON.parse(body || '{}'));
    const lines = [];
    if (turn.content) lines.push({ message: { role: 'assistant', content: turn.content }, done: false });
    if (turn.calls) lines.push({ message: { role: 'assistant', content: '', tool_calls: turn.calls.map((c) => ({ function: { name: c.name, arguments: c.args } })) }, done: false });
    lines.push({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 50, eval_count: 200, eval_duration: 1e9 });
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, stop: () => server.close() })));
}

async function runModel(model, engineUrl) {
  const root = mkdtempSync(join(tmpdir(), 'lotus-novel-'));
  const studio = join(root, 'Lotus Studio'); mkdirSync(studio, { recursive: true });
  const workId = 'novel-test';
  const r = { model, rounds: 0, seconds: 0, statuses: [], asks: 0, bookQuestions: 0 };
  let core;
  const t0 = Date.now();
  try {
    linkBuiltin(studio);
    core = await startCore(join(root, 'data'), studio);
    r.core = core.version;
    await core.kvSet({
      'lotus.settings.v1': JSON.stringify({ agentApproval: 'auto', llmBackend: BUILTIN ? 'builtin' : SERVER ? 'llamacpp' : 'ollama', llamacppUrl: SERVER || undefined, contextWindow: CTX || 8192, autoScale: !CTX, selectedModel: model }),
      'lotus.engineUrls.v1': JSON.stringify({ ollama: engineUrl }),
    });
    const history = [];
    let prompt = STORY.prompt;
    for (let round = 0; round <= ROUNDS; round++) {
      history.push({ role: 'user', content: prompt });
      const { runId } = await core.rpc('agent_start', { model, prompt, workId, memoryOn: false, web: false, options: { temperature: 0.7, ...(CTX ? { numCtx: CTX } : {}) }, messages: [{ role: 'system', content: SYSTEM }, ...history] });
      let run;
      for (;;) {
        await sleep(2000);
        run = await core.rpc('agent_run', { runId });
        if (run && run.status !== 'running') break;
        if (Date.now() - t0 > TIMEOUT) { await core.rpc('agent_stop', { runId }); await sleep(2000); run = await core.rpc('agent_run', { runId }); r.timeout = true; break; }
      }
      r.rounds = round + 1;
      r.statuses.push(run?.status ?? 'unknown');
      history.push({ role: 'assistant', content: run?.reply ?? '' });
      // Questions in the Book panel (0.51+) get the recommended answer, like a user who says "you decide".
      try {
        const snap = await core.rpc('novel_book', { workId });
        for (const q of snap?.questions ?? []) {
          if (q.status !== 'open') continue;
          await core.rpc('novel_answer', { workId, id: q.id, answer: q.recommended || q.options?.[0] || 'You decide.' });
          r.bookQuestions++;
        }
      } catch { /* older Lotus: no Book panel */ }
      const now = bookOf(join(studio, 'Work', workId));
      const s = scoreBook(now.chapters, STORY.words);
      process.stdout.write(`  round ${round + 1}: ${run?.status} · ${s.chapters} chapters · ${s.words} words\n`);
      if (s.finished || r.timeout) break;
      prompt = 'Keep writing the book until all 6 chapters are finished.';
    }
    const got = bookOf(join(studio, 'Work', workId));
    r.mode = got.mode;
    Object.assign(r, scoreBook(got.chapters, STORY.words));
    r.text = got.chapters;
  } catch (e) {
    r.error = e.message;
    Object.assign(r, scoreBook({}, STORY.words));
  } finally {
    r.seconds = Math.round((Date.now() - t0) / 1000);
    r.asks = core?.live.asks ?? 0;
    const tps = core?.live.tokensPerSec ?? [];
    r.tokensPerSec = tps.length ? Math.round(tps.reduce((a, b) => a + b, 0) / tps.length) : 0;
    await core?.stop();
    unlinkBuiltin(studio);
    // The run's database keeps every step and error; worth a look when a run goes wrong.
    try { mkdirSync(OUT, { recursive: true }); copyFileSync(join(root, 'data', 'lotus.db'), join(OUT, `novel-${model.replace(/[^\w.-]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.db`)); } catch { /* no database */ }
    rmSync(root, { recursive: true, force: true });
  }
  return r;
}

const fake = FAKE ? await fakeModel(FAKE) : null;
const engineUrl = fake ? fake.url : OLLAMA;
mkdirSync(OUT, { recursive: true });
const day = new Date().toISOString().slice(0, 10);
const rows = [];
let worst = 100;
for (const model of MODELS) {
  console.log(`Novel test: ${model}`);
  const r = await runModel(model, engineUrl);
  worst = Math.min(worst, r.score);
  const name = `novel-${model.replace(/[^\w.-]+/g, '-')}-${day}`;
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(r, null, 1));
  rows.push(`| ${model} | ${r.core ?? '?'} | **${r.score}** | ${r.kept}/${r.facts.length} | ${r.finished ? 'yes' : 'no'} (${r.chapters}) | ${r.words} | ${r.slips.length} | ${r.repeated} | ${r.cliches} | ${Math.round(r.seconds / 60)} min |`);
  console.log(`  score ${r.score}: facts ${r.kept}/${r.facts.length}, ${r.finished ? 'finished' : 'not finished'}, ${r.words} words, ${r.slips.length} name slips${r.error ? ` (error: ${r.error})` : ''}`);
  for (const f of r.facts) if (!f.ok) console.log(`    missed: ${f.what}${f.example ? ` — "${f.example}"` : ''}`);
}
const md = `# Novel test ${day}\n\n| Model | Lotus | Score | Facts kept | Finished (chapters) | Words | Name slips | Repeated phrases | Stock phrases | Time |\n|---|---|---|---|---|---|---|---|---|---|\n${rows.join('\n')}\n`;
writeFileSync(join(OUT, `novel-${day}.md`), md);
console.log(`\n${md}`);
fake?.stop();
if (MIN && worst < MIN) { console.error(`Score ${worst} is below --min-score ${MIN}.`); process.exit(1); }
