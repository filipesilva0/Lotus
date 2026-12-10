const ORDER = ['debug', 'info', 'warn', 'error'];

export function createLogger({ level = 'info' } = {}) {
  const min = ORDER.indexOf(level) < 0 ? 1 : ORDER.indexOf(level);
  const lines = [];
  const at = (lv) => (message) => { if (ORDER.indexOf(lv) >= min) lines.push(`[${lv.toUpperCase()}] ${message}`); };
  return { lines, debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}
