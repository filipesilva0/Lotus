import { TAX_RATE } from './config.js';

export function invoiceLines(items) {
  return items.map((i) => {
    const net = i.price * i.qty;
    const tax = Math.round(net * TAX_RATE * 100) / 100;
    return { name: i.name, net, tax, total: Math.round((net + tax) * 100) / 100 };
  });
}
