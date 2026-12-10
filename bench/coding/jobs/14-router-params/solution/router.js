// A tiny router: add(method, path, handler), then handle(method, url) -> handler result.
const trim = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, path, handler) {
    this.routes.push({ method: method.toUpperCase(), path, parts: trim(path).split('/'), handler });
    return this;
  }

  handle(method, url) {
    const path = trim(url.split('?')[0]);
    const parts = path.split('/');
    for (const r of this.routes) {
      if (r.method !== method.toUpperCase() || r.parts.length !== parts.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        if (r.parts[i].startsWith(':')) params[r.parts[i].slice(1)] = decodeURIComponent(parts[i]);
        else if (r.parts[i] !== parts[i]) { ok = false; break; }
      }
      if (ok && parts.every((p, i) => !r.parts[i].startsWith(':') || p)) return r.handler({ params, path });
    }
    return { status: 404, body: 'Not found' };
  }
}
