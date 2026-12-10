import http from 'node:http';
import { fileURLToPath } from 'node:url';

export function createServer() {
  const notes = [];
  let next = 1;
  const send = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const readBody = (req) => new Promise((ok, bad) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => { if (!s) return ok({}); try { ok(JSON.parse(s)); } catch (e) { bad(e); } }); });
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const m = /^\/notes(?:\/(\d+))?\/?$/.exec(url.pathname);
    if (!m) return send(res, 404, { error: 'not found' });
    let body = {};
    if (req.method === 'POST' || req.method === 'PATCH') { try { body = await readBody(req); } catch { return send(res, 400, { error: 'bad JSON' }); } }
    if (!m[1]) {
      if (req.method === 'GET') return send(res, 200, notes);
      if (req.method === 'POST') {
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return send(res, 400, { error: 'text is required' });
        const n = { id: next++, text, done: false }; notes.push(n); return send(res, 201, n);
      }
      return send(res, 405, { error: 'method not allowed' });
    }
    const i = notes.findIndex((n) => n.id === Number(m[1]));
    if (i < 0) return send(res, 404, { error: 'no such note' });
    if (req.method === 'GET') return send(res, 200, notes[i]);
    if (req.method === 'PATCH') {
      if (typeof body.text === 'string') { if (!body.text.trim()) return send(res, 400, { error: 'text is empty' }); notes[i].text = body.text.trim(); }
      if (typeof body.done === 'boolean') notes[i].done = body.done;
      return send(res, 200, notes[i]);
    }
    if (req.method === 'DELETE') { notes.splice(i, 1); res.writeHead(204); return res.end(); }
    return send(res, 405, { error: 'method not allowed' });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  createServer().listen(3000, () => console.log('Notes API on http://localhost:3000'));
}
