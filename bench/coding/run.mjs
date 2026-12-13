// Lotus coding bench: real coding jobs given to Lotus's Work mode with a real local model, scored by
// hidden checks the model never sees. See bench/coding/README.md.
//
//   node bench/coding/run.mjs --model qwen3:8b [--model qwen3:4b ...] [options]
//   node bench/coding/run.mjs --list                 # models your Ollama has
//   node bench/coding/run.mjs --fake perfect         # test the bench itself with a scripted "model"
//
// Options
//   --lotusd <path>     the Lotus core to test (default: an installed Lotus, else `bun core/src/main.ts`)
//   --ollama <url>      Ollama address (default http://127.0.0.1:11434)
//   --builtin <folder>  use Lotus's own engine (llama.cpp) and models from this Lotus Studio folder, e.g.
//                       "C:\Users\you\Documents\Lotus Studio". --model is then a Models-page id such as
//                       qwen3.5-9b; a missing one is downloaded into that folder first. Context is sized
//                       automatically, as in the app (unless --ctx is given).
//   --server <url>      use a llama.cpp / LM Studio / OpenAI-style server instead of Ollama
//   --size small|medium|large   the model's size class, once per --model (default: guessed from Ollama)
//   --ctx <tokens>      context window sent with each run (default 4096: what Work mode sends today)
//   --think off|low|medium|high  Work's Think setting (default off)
//   --only 1,5,9        run some jobs only
//   --timeout <s>       give up on a job after this long (default 600)
//   --label <text>      what is being tested, e.g. "0.46.0" (default: the core's version)
//   --save              add the result to scoreboard.json and SCOREBOARD.md
//   --out <folder>      where results go (default bench/coding/results)
//   --min-solved <n>    exit with an error when fewer jobs are solved (CI uses it with --fake perfect)
//
// Needs Node 22 or newer. Python jobs need Python 3 (else they are skipped and the run says so).
// Every job runs in a throwaway folder with a throwaway Lotus data folder: your real Lotus data is not touched.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { BENCH, findPython, lay, loadJobs, runChecks } from './lib/jobs.mjs';
import { saveToScoreboard, summarise, toMarkdown } from './lib/score.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const opts = (k) => argv.flatMap((a, i) => (a === `--${k}` ? [argv[i + 1]] : []));
const OLLAMA = opt('ollama', 'http://127.0.0.1:11434').replace(/\/+$/, '');
const SERVER = (opt('server', '') || '').replace(/\/+$/, '');
const BUILTIN = opt('builtin', '') ? resolve(opt('builtin')) : '';
const OUT = resolve(opt('out', join(BENCH, 'results')));
const ONLY = opt('only', '') ? new Set(opt('only').split(',').map(Number)) : null;
const TIMEOUT = Number(opt('timeout', '600')) * 1000;
// Work sends the app's context setting (4096 by default) to Ollama; the built-in engine sizes it itself.
const CTX = Number(opt('ctx', BUILTIN ? '0' : '4096'));
const CTX_LABEL = CTX || 'auto';
const THINK = opt('think', 'off');
const FAKE = opt('fake', '');
// What the app sends as the system prompt by default (src/App.tsx), before the core adds Work's own.
const SYSTEM = "You are Lotus, a helpful AI assistant running locally on the user's computer. Answer concisely and accurately.";

if (Number(process.versions.node.split('.')[0]) < 22) { console.error('The coding bench needs Node 22 or newer.'); process.exit(2); }

if (argv.includes('--list') && BUILTIN) {
  try { const m = JSON.parse(readFileSync(join(BUILTIN, 'Models', 'models.json'), 'utf8')); for (const x of Object.values(m.installed ?? m)) if (x.kind === 'chat') console.log(`${x.id}  ${((x.bytes ?? 0) / 1e9).toFixed(1)} GB  ${x.title}`); }
  catch (e) { console.log(`No built-in models found in ${join(BUILTIN, 'Models')}: ${e.message}`); }
  process.exit(0);
}
if (argv.includes('--list')) {
  const r = await fetch(`${OLLAMA}/api/tags`).then((x) => x.json()).catch((e) => ({ error: e.message }));
  console.log(r.models ? r.models.map((m) => `${m.name}  ${(m.size / 1e9).toFixed(1)} GB  ${m.details?.parameter_size ?? ''}`).join('\n') : `Can't reach Ollama at ${OLLAMA}: ${r.error}`);
  process.exit(0);
}
const MIN_SOLVED = Number(opt('min-solved', '0'));
let short = false;
const MODELS = FAKE ? [`fake-${FAKE}`] : opts('model');
if (!MODELS.length) { console.error('Give at least one --model (see --list), or --fake perfect to test the bench.'); process.exit(2); }

// ── the Lotus core ───────────────────────────────────────────────────────────
function findLotusd() {
  const given = opt('lotusd', process.env.LOTUSD ?? '');
  if (given) return { cmd: resolve(given), args: [] };
  const la = process.env.LOCALAPPDATA ?? '', pf = process.env.ProgramFiles ?? 'C:\\Program Files';
  for (const p of [join(la, 'Lotus', 'lotusd.exe'), join(la, 'Programs', 'Lotus', 'lotusd.exe'), join(pf, 'Lotus', 'lotusd.exe')]) if (la && existsSync(p)) return { cmd: p, args: [] };
  const src = join(BENCH, '..', '..', 'core', 'src', 'main.ts');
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
  // Live events: approvals and questions are answered like a user who says "go ahead" to everything.
  const live = { turns: 0, asks: 0, approvals: 0, helpers: new Set(), chars: 0, thinking: 0 };
  const ws = new WebSocket(`ws://127.0.0.1:${ready.port}/v1/events?t=${token}`);
  ws.onmessage = (m) => {
    let e; try { e = JSON.parse(String(m.data)); } catch { return; }
    if (e.type !== 'agent') return;
    if (e.kind === 'stats') live.turns++;
    if (e.kind === 'token') live.chars += e.text.length;
    if (e.kind === 'thinking') live.thinking += e.text.length;
    if (e.kind === 'step' && e.step?.data?.helperId) live.helpers.add(e.step.data.helperId);
    if (e.kind === 'step' && e.step?.status === 'waiting') {
      live.approvals++;
      rpc('agent_decide', { runId: e.runId, stepId: e.step.id, allow: true, always: true }).catch(() => {});
    }
    if (e.kind === 'ask') {
      live.asks++;
      rpc('agent_answer', { runId: e.runId, askId: e.askId, answer: 'Please decide that yourself and finish the job.' }).catch(() => {});
    }
  };
  await new Promise((r) => { ws.onopen = r; setTimeout(r, 3000); });
  return {
    version: ready.version, live, rpc,
    kvSet: (set) => call('/v1/kv', { method: 'PUT', body: JSON.stringify({ set, remove: [], origin: 'coding-bench' }) }),
    stop: () => new Promise((r) => { try { ws.close(); } catch { /* closed */ } p.on('exit', r); p.stdin.end(); setTimeout(() => { p.kill(); r(); }, 4000); }),
  };
}

// ── the built-in engine: the real Engines and Models folders, linked into each throwaway studio ──
function linkBuiltin(studio) {
  if (!BUILTIN) return;
  for (const f of ['Engines', 'Models']) {
    const target = join(BUILTIN, f);
    if (!existsSync(target)) throw new Error(`${target} doesn't exist: is ${BUILTIN} your Lotus Studio folder?`);
    symlinkSync(target, join(studio, f), process.platform === 'win32' ? 'junction' : 'dir');
  }
}
/** Remove the links first, so deleting the throwaway folder can never reach the real models. */
function unlinkBuiltin(studio) {
  for (const f of ['Engines', 'Models']) { const p = join(studio, f); try { if (lstatSync(p).isSymbolicLink() || process.platform === 'win32') unlinkSync(p); } catch { /* not there */ } }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Make sure llama.cpp and the model are there (downloading into the real folder if not). */
async function ensureBuiltin(model) {
  const root = mkdtempSync(join(tmpdir(), 'lotus-bench-prep-'));
  const studio = join(root, 'Lotus Studio'); mkdirSync(studio, { recursive: true });
  let core;
  try {
    linkBuiltin(studio);
    core = await startCore(join(root, 'data'), studio);
    const wait = async (jobId, what) => {
      let last = '';
      for (;;) {
        await sleep(3000);
        const j = (await core.rpc('builtin_status')).jobs.find((x) => x.id === jobId);
        if (!j) continue;
        const line = `${what}: ${j.total ? Math.round((j.done / j.total) * 100) : 0}% ${j.step ?? ''}`;
        if (line !== last) { process.stdout.write(`\r${line}   `); last = line; }
        if (j.state === 'done') { console.log(''); return; }
        if (j.state === 'error' || j.state === 'cancelled') throw new Error(`${what} failed: ${j.error ?? j.state}`);
      }
    };
    const st = await core.rpc('builtin_status');
    const llama = st.engines.find((e) => e.id === 'llama');
    if (!llama?.installed) await wait((await core.rpc('builtin_install', { engine: 'llama' })).jobId, 'Downloading llama.cpp');
    const have = (await core.rpc('models_installed')).models.some((m) => m.id === model);
    if (!have) await wait((await core.rpc('models_install', { id: model })).jobId, `Downloading ${model}`);
  } finally {
    await core?.stop(); unlinkBuiltin(studio); rmSync(root, { recursive: true, force: true });
  }
}

// ── a scripted model, to test the bench without a real one ──────────────────
// perfect: plans, then writes the reference answer with files.write. lazy: says it's done and does nothing.
let fakeJob = null, fakeProject = '';
function fakeOllama(kind) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/api/version') return json({ version: '0.12.0' });
    if (url.pathname === '/api/ps') return json({ models: [] });
    if (url.pathname === '/api/show') return json({ capabilities: ['completion', 'tools'], details: { parameter_size: '8B' } });
    if (url.pathname === '/api/tags') return json({ models: [{ name: `fake-${kind}`, size: 5e9, details: { parameter_size: '8B' } }] });
    let body = ''; for await (const c of req) body += c;
    const b = JSON.parse(body || '{}');
    const called = (name) => (b.messages ?? []).some((m) => m.role === 'assistant' && m.tool_calls?.some((t) => t.function.name === name));
    let turn;
    if (kind === 'lazy' || !b.tools?.length) turn = { content: 'All done! I fixed everything.' };
    else if (!called('plan_set')) turn = { calls: [{ name: 'plan_set', args: { steps: ['Look at the project', 'Make the change', 'Check it'] } }] };
    else if (!called('files_write')) {
      const sol = join(fakeJob.dir, 'solution');
      const files = [];
      const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f !== '.delete') files.push(p); } };
      walk(sol);
      turn = { calls: files.map((p) => ({ name: 'files_write', args: { path: join(fakeProject, relative(sol, p)), content: readFileSync(p, 'utf8'), mode: 'overwrite' } })) };
    } else if (!called('files_delete') && existsSync(join(fakeJob.dir, 'solution', '.delete')) && b.tools.some((t) => t.function?.name === 'files_delete')) {
      // Files the answer no longer has (solution/.delete, one path per line), with the coding mode's delete tool.
      const gone = readFileSync(join(fakeJob.dir, 'solution', '.delete'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      turn = { calls: gone.map((rel) => ({ name: 'files_delete', args: { path: join(fakeProject, rel) } })) };
    } else turn = { content: 'Done: I changed the files in your project.' };
    const lines = [];
    if (turn.content) lines.push({ message: { role: 'assistant', content: turn.content }, done: false });
    if (turn.calls) lines.push({ message: { role: 'assistant', content: '', tool_calls: turn.calls.map((c) => ({ function: { name: c.name, arguments: c.args } })) }, done: false });
    lines.push({ message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 50, eval_count: 20, eval_duration: 1e9 });
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.end(lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}`, stop: () => server.close() })));
}

// ── one job ──────────────────────────────────────────────────────────────────
const sizeFromName = (id) => { const b = Math.max(0, ...[...String(id).toLowerCase().matchAll(/(\d+(?:\.\d+)?)b(?![a-z])/g)].map((m) => +m[1])); return b ? sizeOf(`${b}B`) : ''; };
const sizeOf = (paramSize) => { const b = parseFloat(String(paramSize).replace(/[^\d.]/g, '')); return !b ? '' : b < 6 ? 'small' : b < 16 ? 'medium' : 'large'; };
// --size can be given once per --model, in the same order (else it is guessed from Ollama).
const sizeFor = (model) => { const sz = opts('size'); return sz.length > 1 ? sz[MODELS.indexOf(model)] ?? '' : sz[0] ?? ''; };
async function modelInfo(model) {
  if (FAKE || SERVER) return { size: sizeFor(model) || 'medium', params: '' };
  if (BUILTIN) return { size: sizeFor(model) || sizeFromName(model) || 'medium', params: '', engine: 'built-in llama.cpp' };
  try {
    const r = await fetch(`${OLLAMA}/api/show`, { method: 'POST', body: JSON.stringify({ model }) }).then((x) => x.json());
    return { size: sizeFor(model) || sizeOf(r.details?.parameter_size) || 'medium', params: r.details?.parameter_size ?? '', quant: r.details?.quantization_level ?? '' };
  } catch { return { size: sizeFor(model) || 'medium', params: '' }; }
}

/** Files the run left in Work's own artifacts folder instead of the project. */
function strays(studio, workId) {
  const d = join(studio, 'Work', workId);
  try { return readdirSync(d).filter((f) => !f.startsWith('.')); } catch { return []; }
}

async function runJob(job, model, python, engineUrl) {
  const root = mkdtempSync(join(tmpdir(), 'lotus-bench-'));
  const data = join(root, 'data'), studio = join(root, 'Lotus Studio');
  const project = join(root, 'projects', job.id.slice(3));
  mkdirSync(data, { recursive: true }); mkdirSync(studio, { recursive: true }); mkdirSync(project, { recursive: true });
  lay(job, project);
  fakeJob = job; fakeProject = project;
  const r = { n: job.n, id: job.id, title: job.title, kind: job.kind, lang: job.lang, size: job.size, status: '', solved: false, passed: 0, total: 0, score: 0, checks: [], seconds: 0, steps: 0, tools: {}, failedSteps: 0, turns: 0, asks: 0, helpers: 0, strays: [], unverified: [], reply: '' };
  const workId = `bench-${job.id}`;
  let core;
  try {
    linkBuiltin(studio);
    core = await startCore(data, studio);
    r.core = core.version;
    await core.kvSet({
      'lotus.settings.v1': JSON.stringify({ agentApproval: 'auto', llmBackend: BUILTIN ? 'builtin' : SERVER ? 'llamacpp' : 'ollama', llamacppUrl: SERVER || undefined, contextWindow: CTX || 4096, autoScale: !CTX, selectedModel: model }),
      'lotus.engineUrls.v1': JSON.stringify({ ollama: engineUrl }),
    });
    const t0 = Date.now();
    const { runId } = await core.rpc('agent_start', {
      model, prompt: job.prompt, workId, memoryOn: true, web: true, folders: [project],
      options: { temperature: 0.7, ...(CTX ? { numCtx: CTX } : {}) }, think: THINK,
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: job.prompt }],
    });
    let run;
    for (;;) {
      await new Promise((x) => setTimeout(x, 1000));
      run = await core.rpc('agent_run', { runId });
      if (run && run.status !== 'running') break;
      if (Date.now() - t0 > TIMEOUT) { await core.rpc('agent_stop', { runId }); r.status = 'timeout'; await new Promise((x) => setTimeout(x, 2000)); break; }
    }
    run = await core.rpc('agent_run', { runId });
    r.seconds = Math.round((Date.now() - t0) / 1000);
    r.status ||= run?.status ?? 'unknown';
    const steps = run?.steps ?? [];
    r.steps = steps.length;
    for (const s of steps) r.tools[s.tool] = (r.tools[s.tool] ?? 0) + 1;
    r.failedSteps = steps.filter((s) => s.status === 'error').length;
    // 0.50: Lotus's own checks before Done (the last one is what the run ended with).
    const lastCheck = [...steps].reverse().find((s) => s.tool === 'project.check');
    r.lotusChecks = lastCheck ? { ok: lastCheck.status === 'done', rounds: steps.filter((s) => s.tool === 'project.check').length, detail: String(lastCheck.detail ?? '').slice(0, 300) } : null;
    r.reply = (run?.reply ?? '').slice(0, 1500);
    r.unverified = run?.unverified ?? [];
    r.mode = run?.mode ?? '';
    r.turns = core.live.turns; r.asks = core.live.asks; r.helpers = core.live.helpers.size;
    r.strays = strays(studio, workId);
  } catch (e) {
    r.status = 'error'; r.reply = `bench error: ${e.message}`;
  } finally {
    await core?.stop();
    unlinkBuiltin(studio);
  }
  const c = await runChecks(job, project, { python });
  Object.assign(r, { checks: c.checks, passed: c.passed, total: c.total, score: c.score, solved: c.total > 0 && c.passed === c.total });
  unlinkBuiltin(studio);
  rmSync(root, { recursive: true, force: true });
  return r;
}

// ── the run ──────────────────────────────────────────────────────────────────
const python = findPython();
const jobs = loadJobs().filter((j) => !ONLY || ONLY.has(j.n));
mkdirSync(OUT, { recursive: true });
const fake = FAKE ? await fakeOllama(FAKE) : null;
const engineUrl = fake ? fake.url : OLLAMA;
if (!fake && !SERVER && !BUILTIN) {
  const ok = await fetch(`${OLLAMA}/api/version`).then((x) => x.ok).catch(() => false);
  if (!ok) { console.error(`Can't reach Ollama at ${OLLAMA}. Start Ollama, or pass --ollama <url> or --server <url>.`); process.exit(2); }
}
if (!python) console.log('No Python 3 found: the Python jobs are skipped (install Python 3 to run all 30).');
const day = new Date().toISOString().slice(0, 10);

for (const model of MODELS) {
  const info = await modelInfo(model);
  if (BUILTIN) await ensureBuiltin(model);
  const started = Date.now();
  console.log(`\n== ${model} (${info.size}${info.params ? `, ${info.params}` : ''}) · ${jobs.length} jobs · ${BUILTIN ? 'built-in engine' : SERVER ? SERVER : 'Ollama'} · context ${CTX_LABEL} · think ${THINK}`);
  const results = [];
  let core = '';
  for (const job of jobs) {
    if (job.lang === 'py' && !python) { results.push({ n: job.n, id: job.id, title: job.title, kind: job.kind, lang: job.lang, size: job.size, status: 'skipped', solved: false, passed: 0, total: 0, score: 0 }); continue; }
    const r = await runJob(job, model, python, engineUrl);
    core ||= r.core ?? '';
    results.push(r);
    appendFileSync(join(OUT, 'progress.jsonl'), `${JSON.stringify({ model, ...r })}\n`);
    const tools = Object.entries(r.tools ?? {}).map(([k, v]) => `${k}×${v}`).join(' ') || 'no steps';
    console.log(`${r.solved ? 'SOLVED' : r.passed ? 'PART  ' : 'FAIL  '} ${job.id.padEnd(24)} ${r.passed}/${r.total}  ${String(r.seconds).padStart(4)} s  ${r.status}  ${tools}${r.strays?.length ? `  (wrote ${r.strays.length} file(s) outside the project)` : ''}`);
  }
  const res = { model, size: info.size, params: info.params, quant: info.quant ?? '', label: opt('label', '') || (FAKE ? 'bench self-test' : core), core, date: day, engine: BUILTIN ? 'built-in' : SERVER ? 'server' : 'ollama', ctx: CTX_LABEL, think: THINK, python: !!python, minutes: Math.round((Date.now() - started) / 6000) / 10, results };
  res.summary = summarise(res);
  const slug = `${day}-${model.replace(/[^a-z0-9.]+/gi, '-')}`;
  writeFileSync(join(OUT, `${slug}.json`), JSON.stringify(res, null, 2));
  writeFileSync(join(OUT, `${slug}.md`), toMarkdown(res));
  const s = res.summary;
  console.log(`\n${model}: solved ${s.solved}/${s.ran} jobs · score ${s.score}% · ${res.minutes} min → ${join(OUT, `${slug}.md`)}`);
  if (argv.includes('--save')) { const cmp = saveToScoreboard(res); console.log(cmp); }
  if (s.solved < MIN_SOLVED) { short = true; console.log(`Expected at least ${MIN_SOLVED} solved.`); }
}
fake?.stop();
process.exit(short ? 1 : 0);
