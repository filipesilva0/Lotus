// 0.25: export file names (DOM-free: the core uses it too).

/** A file name from the chat title: no characters Windows refuses, at most 80 long. */
export function exportFileName(title: string, ext: string): string {
  const base = title.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'Chat';
  return `${base}.${ext}`;
}
