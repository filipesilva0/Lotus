import { TAX_RATE } from './config.js';

export function withTax(net) {
  return Math.round(net * (1 + TAX_RATE) * 100) / 100;
}
