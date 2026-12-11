export function withTax(net) {
  return Math.round(net * (1 + 0.2) * 100) / 100;
}
