import { invoiceLines } from './invoice.js';

export function receiptText(items) {
  const lines = invoiceLines(items);
  const total = lines.reduce((s, l) => s + l.total, 0);
  return [...lines.map((l) => `${l.name}: ${l.total.toFixed(2)}`), `Tax rate: ${0.2 * 100}%`, `Total: ${total.toFixed(2)}`].join('\n');
}
