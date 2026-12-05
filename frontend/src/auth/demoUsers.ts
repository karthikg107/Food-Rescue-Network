import type { User } from '../api/types';

// Fictional demo accounts (PRD section 5). The IDs must match the seed data
// in the database so the backend's role checks line up with the switcher.
export const DEMO_USERS: User[] = [
  { id: 'u-provider-1', displayName: 'North Hall Cafeteria', role: 'PROVIDER' },
  { id: 'u-provider-2', displayName: 'Engineering Café', role: 'PROVIDER' },
  { id: 'u-recipient-1', displayName: 'Demo Student A', role: 'RECIPIENT' },
  { id: 'u-recipient-2', displayName: 'Demo Student B', role: 'RECIPIENT' },
  { id: 'u-admin-1', displayName: 'Demo Operator', role: 'ADMIN' },
];

const STORAGE_KEY = 'frn.actingUserId';

let actingUserId: string =
  localStorage.getItem(STORAGE_KEY) ?? 'u-recipient-1';

export function getActingUser(): User {
  return DEMO_USERS.find((u) => u.id === actingUserId) ?? DEMO_USERS[2];
}

export function setActingUser(id: string): void {
  actingUserId = id;
  localStorage.setItem(STORAGE_KEY, id);
}
