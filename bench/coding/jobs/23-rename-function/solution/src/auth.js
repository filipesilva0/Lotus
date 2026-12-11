import { getUser } from './user.js';

export function canEdit(id) {
  const u = getUser(id);
  return !!u && (u.role === 'admin' || u.role === 'editor');
}
