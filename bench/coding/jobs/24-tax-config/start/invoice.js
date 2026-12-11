export function invoiceLines(items) {
  return items.map((i) => {
    const net = i.price * i.qty;
    const tax = Math.round(net * 0.2 * 100) / 100;
    return { name: i.name, net, tax, total: Math.round((net + tax) * 100) / 100 };
  });
}
