const USERS = [
  { id: 1, name: 'Ana', role: 'admin' },
  { id: 2, name: 'Rui', role: 'editor' },
  { id: 3, name: 'Eva', role: 'viewer' },
];

export function getUser(id) {
  return USERS.find((u) => u.id === id) ?? null;
}

export function allUsers() {
  return [...USERS];
}
