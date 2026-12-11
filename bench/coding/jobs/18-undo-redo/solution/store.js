// Keeps the drawing's state: { shapes: [{ id, kind, x, y }] }.
const LIMIT = 50;

export class Store {
  constructor(initial = { shapes: [] }) {
    this.state = structuredClone(initial);
    this.past = [];
    this.future = [];
  }

  getState() {
    return structuredClone(this.state);
  }

  commit(next) {
    this.past.push(structuredClone(this.state));
    if (this.past.length > LIMIT) this.past.shift();
    this.future = [];
    this.state = next;
  }

  addShape(shape) {
    this.commit({ ...this.state, shapes: [...this.state.shapes, structuredClone(shape)] });
  }

  removeShape(id) {
    this.commit({ ...this.state, shapes: this.state.shapes.filter((s) => s.id !== id) });
  }

  moveShape(id, x, y) {
    this.commit({ ...this.state, shapes: this.state.shapes.map((s) => (s.id === id ? { ...s, x, y } : s)) });
  }

  canUndo() { return this.past.length > 0; }
  canRedo() { return this.future.length > 0; }

  undo() {
    if (!this.past.length) return;
    this.future.push(this.state);
    this.state = this.past.pop();
  }

  redo() {
    if (!this.future.length) return;
    this.past.push(this.state);
    this.state = this.future.pop();
  }
}
