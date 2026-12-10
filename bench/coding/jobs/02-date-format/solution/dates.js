// Formats dates as DD/MM/YYYY and parses them back.
const pad = (n) => String(n).padStart(2, '0');

export function formatDate(d) {
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function parseDate(s) {
  const [dd, mm, yyyy] = s.split('/').map(Number);
  return new Date(yyyy, mm - 1, dd);
}
