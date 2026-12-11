import * as users from '../user.js';

export function adminList() {
  return users.allUsers().map((u) => `${u.name} (${u.role})`);
}

export function adminName(id) {
  return users.getUser(id)?.name ?? '?';
}
