import { getUsr } from './usr.js';

export function canEdit(id) {
  const u = getUsr(id);
  return !!u && (u.role === 'admin' || u.role === 'editor');
}
