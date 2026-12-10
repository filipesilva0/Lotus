// The counter's logic (no page code here, so it can be tested on its own).
export class Counter {
  constructor() {
    this.value = 0;
  }

  increment() {
    this.value += 1;
    return this.value;
  }

  decrement() {
    this.value -= 1;
    return this.value;
  }
}
