// A stand-in for llama-server in tests: /health, and /v1/chat/completions streaming one tool call
// when tools are offered and the last message is the user's, else a plain reply. Writes each request
// body to $FAKE_LOG (one JSON per line) so tests can check what Lotus sent.
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
if (process.argv.includes('--help')) { process.stdout.write('usage: llama-server [options]\n  --jinja\n  --reasoning-format FORMAT\n  --n-cpu-moe N\n'); process.exit(0); }
const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const port = Number(arg('--port'));
const log = process.env.FAKE_LOG;
let loaded = false;
setTimeout(() => { loaded = true; }, 300);
// 0.42: a settings file (FAKE_CFG, or fake.json next to the compiled .exe on Windows, where Bun doesn't
// pass environment changes on to programs it starts): { args: file to write the arguments to, auth:
// check --api-key like llama-server (a comma-separated list; every route but /health
// needs one of the keys, as llama.cpp b12651 does) }. It always listens on 127.0.0.1, even when told --host 0.0.0.0, so a test
// never opens the network (or makes Windows Firewall ask).
const cfg = (() => { try { return JSON.parse(readFileSync(process.env.FAKE_CFG ?? join(dirname(process.execPath), 'fake.json'), 'utf8')) as { args?: string; auth?: boolean }; } catch { return {}; } })();
const keys = (arg('--api-key') ?? '').split(',').filter(Boolean);
if (cfg.args) appendFileSync(cfg.args, `${process.argv.slice(2).join(' ')}
`);
Bun.serve({
  hostname: '127.0.0.1', port,
  async fetch(req) {
    if (cfg.auth && keys.length) {
      const p = new URL(req.url).pathname;
      const given = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      if (!['/health', '/v1/health'].includes(p) && !keys.includes(given)) return Response.json({ error: { code: 401, message: 'Invalid API Key', type: 'authentication_error' } }, { status: 401 });
    }
    // The desktop app reaches llama-server through its own HTTP layer (no browser cross-origin rules);
    // the browser test harness calls it directly, so answer like a server that allows that.
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const res = await handle(req);
    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  },
});

async function handle(req: Request): Promise<Response> {
    const u = new URL(req.url);
    if (u.pathname === '/health') return loaded ? Response.json({ status: 'ok' }) : Response.json({ error: { code: 503, message: 'Loading model' } }, { status: 503 });
    if (u.pathname === '/v1/models') return Response.json({ object: 'list', data: [{ id: arg('--alias') ?? 'model', object: 'model' }] });
    if (u.pathname !== '/v1/chat/completions') return new Response('nf', { status: 404 });
    const body = await req.json() as { messages: { role: string; content: unknown }[]; tools?: unknown[] };
    if (log) appendFileSync(log, `${JSON.stringify({ argv: process.argv.slice(2), body })}\n`);
    const last = body.messages[body.messages.length - 1];
    const enc = new TextEncoder();
    const chunks: unknown[] = [];
    if (body.tools?.length && last.role === 'user') {
      chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'task_add', arguments: '{"title":"Buy ' } }] } }] });
      chunks.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'milk"}' } }] } }] });
    } else {
      const text = String(last.content ?? '');
      const review = /^Rethink your answer above \(review (\d+) of (\d+)\)/.exec(text);
      chunks.push({ choices: [{ delta: { content: review ? `Improved answer, version ${Number(review[1]) + 1}.` : last.role === 'tool' ? 'I added the task “Buy milk”.' : 'Hello from the built-in engine.' } }] });
    }
    const stream = new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(`data: ${JSON.stringify(ch)}\n\n`)); c.enqueue(enc.encode('data: [DONE]\n\n')); c.close(); } });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}
