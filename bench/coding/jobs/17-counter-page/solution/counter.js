// The counter's logic (no page code here, so it can be tested on its own).
export class Counter {
  constructor() {
    this.value = 0;
    this.step = 1;
  }

  setStep(n) {
    if (Number.isInteger(n) && n >= 1) this.step = n;
    return this.step;
  }

  increment() {
    this.value += this.step;
    return this.value;
  }

  decrement() {
    this.value = Math.max(0, this.value - this.step);
    return this.value;
  }

  reset() {
    this.value = 0;
    return this.value;
  }
}
