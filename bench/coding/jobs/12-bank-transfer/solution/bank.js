export class Bank {
  constructor() {
    this.accounts = new Map();
    this.history = [];
  }

  open(id, balance = 0) {
    if (this.accounts.has(id)) throw new Error(`Account ${id} already exists`);
    this.accounts.set(id, balance);
    this.history.push({ type: 'open', id, balance });
  }

  balance(id) {
    if (!this.accounts.has(id)) throw new Error(`No account ${id}`);
    return this.accounts.get(id);
  }

  deposit(id, amount) {
    if (amount <= 0) throw new Error('Amount must be more than zero');
    this.accounts.set(id, this.balance(id) + amount);
    this.history.push({ type: 'deposit', id, amount });
  }

  transfer(from, to, amount) {
    const a = this.balance(from);
    const b = this.balance(to);
    if (!(amount > 0)) throw new Error('Amount must be more than zero');
    if (a < amount) throw new Error('Not enough money');
    this.accounts.set(from, a - amount);
    this.accounts.set(to, b + amount);
    this.history.push({ type: 'transfer', from, to, amount });
  }
}
