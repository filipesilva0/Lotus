// Splits a list into pages.
export function pageCount(total, perPage) {
  return Math.floor(total / perPage);
}

export function getPage(items, page, perPage = 10) {
  // page starts at 1
  if (page < 1 || page > pageCount(items.length, perPage)) return [];
  const start = (page - 1) * perPage;
  return items.slice(start, start + perPage);
}
