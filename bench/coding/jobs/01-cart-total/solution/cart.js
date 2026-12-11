// A tiny shopping cart.
export function lineTotal(item) {
  return item.price * (item.qty ?? 1);
}

export function cartTotal(items, discount = 0) {
  let total = 0;
  for (const item of items) total += lineTotal(item);
  total = total - total * discount;
  return Math.round(total * 100) / 100;
}
