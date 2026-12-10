import { test, imp, assert } from '../../lib/kit.mjs';
async function api() {
  const { createServer } = await imp('server.js');
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const call = async (method, path, body, raw) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) }); const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch {} return { status: r.status, body: j }; };
  return { call, close: () => new Promise((r) => { s.closeAllConnections?.(); s.close(r); }) };
}
const T = (fn) => async () => { const a = await api(); try { await fn(a.call); } finally { await a.close(); } };
test('create and list', T(async (c) => { const r = await c('POST', '/notes', { text: 'buy milk' }); assert.equal(r.status, 201); assert.deepEqual(r.body, { id: 1, text: 'buy milk', done: false }); await c('POST', '/notes', { text: 'call Ana' }); const l = await c('GET', '/notes'); assert.equal(l.status, 200); assert.deepEqual(l.body.map((n) => n.id), [1, 2]); }));
test('empty text is 400', T(async (c) => { const r = await c('POST', '/notes', { text: '' }); assert.equal(r.status, 400); assert.ok(r.body && r.body.error); const r2 = await c('POST', '/notes', {}); assert.equal(r2.status, 400); }));
test('bad JSON is 400', T(async (c) => { const r = await c('POST', '/notes', undefined, '{oops'); assert.equal(r.status, 400); }));
test('patch marks done', T(async (c) => { await c('POST', '/notes', { text: 'a' }); const r = await c('PATCH', '/notes/1', { done: true }); assert.equal(r.status, 200); assert.equal(r.body.done, true); assert.equal(r.body.text, 'a'); }));
test('patch changes text', T(async (c) => { await c('POST', '/notes', { text: 'a' }); const r = await c('PATCH', '/notes/1', { text: 'b' }); assert.equal(r.body.text, 'b'); }));
test('delete is 204 and gone', T(async (c) => { await c('POST', '/notes', { text: 'a' }); const r = await c('DELETE', '/notes/1'); assert.equal(r.status, 204); assert.deepEqual((await c('GET', '/notes')).body, []); }));
test('unknown id is 404', T(async (c) => { const r = await c('PATCH', '/notes/9', { done: true }); assert.equal(r.status, 404); assert.ok(r.body && r.body.error); assert.equal((await c('DELETE', '/notes/9')).status, 404); }));
test('ids keep counting after delete', T(async (c) => { await c('POST', '/notes', { text: 'a' }); await c('POST', '/notes', { text: 'b' }); await c('DELETE', '/notes/2'); const r = await c('POST', '/notes', { text: 'c' }); assert.equal(r.body.id, 3); }));
