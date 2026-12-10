import * as users from '../usr.js';

export function adminList() {
  return users.allUsers().map((u) => `${u.name} (${u.role})`);
}

export function adminName(id) {
  return users.getUsr(id)?.name ?? '?';
}
