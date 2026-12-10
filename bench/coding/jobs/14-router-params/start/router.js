// A tiny router: add(method, path, handler), then handle(method, url) -> handler result.
export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, path, handler) {
    this.routes.push({ method: method.toUpperCase(), path, handler });
    return this;
  }

  handle(method, url) {
    const path = url.split('?')[0];
    for (const r of this.routes) {
      if (r.method === method.toUpperCase() && r.path === path) {
        return r.handler({ params: {}, path });
      }
    }
    return { status: 404, body: 'Not found' };
  }
}
