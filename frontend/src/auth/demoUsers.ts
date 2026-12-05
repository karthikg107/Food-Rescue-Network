import type { Id, User } from '../api/types';

// Fictional demo accounts. They must match db/seeds/demo_seed.sql exactly,
// because the API looks up the role from the users table.
export const DEMO_USERS: User[] = [
  { id: 1, displayName: 'Demo Admin', role: 'ADMIN', locationId: null },
  { id: 2, displayName: 'North Hall Kitchen', role: 'PROVIDER', locationId: 1 },
  { id: 3, displayName: 'Riverside Cafe Staff', role: 'PROVIDER', locationId: 2 },
  { id: 4, displayName: 'Alex (demo student)', role: 'RECIPIENT', locationId: null },
  { id: 5, displayName: 'Sam (demo student)', role: 'RECIPIENT', locationId: null },
  { id: 6, displayName: 'Campus Pantry (demo)', role: 'RECIPIENT', locationId: null },
];

const DEFAULT_USER_ID = 4;
// v2: IDs changed from strings to the database's numeric IDs.
const STORAGE_KEY = 'frn.actingUserId.v2';

function stored(): Id {
  const n = Number(localStorage.getItem(STORAGE_KEY));
  return DEMO_USERS.some((u) => u.id === n) ? n : DEFAULT_USER_ID;
}

let actingUserId: Id = stored();

export function getActingUser(): User {
  return DEMO_USERS.find((u) => u.id === actingUserId)!;
}

export function setActingUser(id: Id): void {
  actingUserId = id;
  localStorage.setItem(STORAGE_KEY, String(id));
}

export function demoUserName(id: Id): string {
  return DEMO_USERS.find((u) => u.id === id)?.displayName ?? `User #${id}`;
}
