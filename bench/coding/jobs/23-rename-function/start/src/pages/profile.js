import { getUsr } from '../usr.js';

export function profileTitle(id) {
  const user = getUsr(id);
  return user ? `${user.name}'s profile` : 'Unknown user';
}
