// Keeps the drawing's state: { shapes: [{ id, kind, x, y }] }.
export class Store {
  constructor(initial = { shapes: [] }) {
    this.state = structuredClone(initial);
  }

  getState() {
    return this.state;
  }

  addShape(shape) {
    this.state = { ...this.state, shapes: [...this.state.shapes, shape] };
  }

  removeShape(id) {
    this.state = { ...this.state, shapes: this.state.shapes.filter((s) => s.id !== id) };
  }

  moveShape(id, x, y) {
    this.state = { ...this.state, shapes: this.state.shapes.map((s) => (s.id === id ? { ...s, x, y } : s)) };
  }
}
