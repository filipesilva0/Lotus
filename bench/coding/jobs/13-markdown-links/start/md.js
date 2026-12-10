// A tiny Markdown renderer: one line in, HTML out.
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function inline(text) {
  return escape(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>');
}

export function render(md) {
  return md.split('\n').map((line) => {
    const h = /^(#{1,3}) (.*)$/.exec(line);
    if (h) return `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`;
    if (!line.trim()) return '';
    return `<p>${inline(line)}</p>`;
  }).filter(Boolean).join('\n');
}
