// In-browser stand-in for the backend, used when no API URL is configured.
// It mirrors the real system so the UI can be built and demoed before the
// backend is deployed:
// - the data is db/seeds/demo_seed.sql (same IDs, names and quantities), so
//   the totals match docs/demo-checklist.md;
// - the rules follow the SQL recipes in docs/integration-notes.md.
//
// Data lives in localStorage so it survives a reload. "Reset demo data" in
// the demo banner reseeds it.

import { demoUserName, getActingUser } from '../auth/demoUsers';
import {
  ApiError,
  type Api,
  type HandoffStatus,
  type Id,
  type ImpactTotals,
  type Listing,
  type ListingFilters,
  type ListingInput,
  type ListingUpdate,
  type Location,
  type ProviderListing,
  type Reservation,
  type ReservationStatus,
  type ReservationWithListing,
  type Role,
} from './types';

type StoredListing = Omit<Listing, 'providerName' | 'locationName'>;
type StoredReservation = Omit<Reservation, 'recipientName'>;

interface MockDb {
  locations: Location[];
  listings: StoredListing[];
  reservations: StoredReservation[];
  nextId: { listing: number; reservation: number };
}

// v2: switched to the database seed and numeric IDs.
const STORAGE_KEY = 'frn.mockDb.v2';
const LATENCY_MS = 250;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const iso = (ms: number) => new Date(ms).toISOString();

/** Same rows as db/seeds/demo_seed.sql, with times relative to now. */
function seed(now = Date.now()): MockDb {
  const listing = (
    id: Id, providerId: Id, locationId: Id, title: string, description: string,
    offered: number, available: number, start: number, end: number,
    allowCancellation: boolean, status: Listing['status'], created: number,
  ): StoredListing => ({
    id, providerId, locationId, title, description,
    quantityOffered: offered, quantityAvailable: available,
    pickupStart: iso(now + start), pickupEnd: iso(now + end),
    imageUrl: null, allowCancellation, status,
    createdAt: iso(now + created), updatedAt: iso(now + created),
  });
  const reservation = (
    id: Id, listingId: Id, recipientId: Id, quantity: number, status: ReservationStatus, created: number,
  ): StoredReservation => ({
    id, listingId, recipientId, quantity, status, createdAt: iso(now + created), updatedAt: iso(now + created),
  });

  return {
    locations: [
      { id: 1, name: 'North Hall Dining', description: 'Fictional demo cafeteria, ground floor side entrance' },
      { id: 2, name: 'Riverside Cafe', description: 'Fictional demo cafe, pickup counter by the windows' },
      { id: 3, name: 'Engineering Commons Kiosk', description: 'Fictional demo kiosk, no provider assigned yet' },
    ],
    listings: [
      listing(1, 2, 1, 'Veggie wraps', 'Assorted vegetable wraps from the lunch line.',
        20, 17, -30 * MINUTE, 3 * HOUR, true, 'ACTIVE', -45 * MINUTE),
      listing(2, 3, 2, 'Lentil soup (16 oz cups)', 'Lidded cups, bring a bag.',
        12, 8, 1 * HOUR, 5 * HOUR, true, 'ACTIVE', -20 * MINUTE),
      listing(3, 2, 1, 'Fruit cups', 'Mixed fruit cups.',
        6, 0, 0, 2 * HOUR, false, 'FULLY_RESERVED', -1 * HOUR),
      listing(4, 3, 2, 'Pasta trays', "Half-size trays from yesterday's event.",
        10, 0, -(DAY + 2 * HOUR), -DAY, true, 'COMPLETED', -(DAY + 3 * HOUR)),
      listing(5, 2, 1, 'Bagels', 'Plain and sesame.',
        15, 11, -(2 * DAY + 3 * HOUR), -2 * DAY, true, 'EXPIRED', -(2 * DAY + 4 * HOUR)),
      listing(6, 2, 1, 'Salad bowls', 'Cancelled by provider (demo).',
        8, 8, 2 * HOUR, 4 * HOUR, true, 'CANCELLED', -10 * MINUTE),
      // Past deadline but still ACTIVE: the first expiry run expires it.
      listing(7, 3, 2, 'Blueberry muffins', 'Past deadline, waiting for the expiry job.',
        9, 9, -2 * HOUR, -10 * MINUTE, true, 'ACTIVE', -3 * HOUR),
    ],
    reservations: [
      reservation(1, 1, 4, 3, 'RESERVED', -25 * MINUTE),
      reservation(2, 1, 5, 2, 'CANCELLED', -20 * MINUTE),
      reservation(3, 2, 6, 4, 'RESERVED', -15 * MINUTE),
      reservation(4, 3, 4, 2, 'RESERVED', -50 * MINUTE),
      reservation(5, 3, 6, 4, 'RESERVED', -40 * MINUTE),
      reservation(6, 4, 5, 5, 'COLLECTED', -(DAY + 2 * HOUR)),
      reservation(7, 4, 4, 3, 'COLLECTED', -(DAY + 2 * HOUR)),
      reservation(8, 4, 6, 2, 'NO_SHOW', -(DAY + 2 * HOUR)),
      reservation(9, 5, 5, 4, 'COLLECTED', -(2 * DAY + 2 * HOUR)),
    ],
    nextId: { listing: 8, reservation: 10 },
  };
}

function load(): MockDb {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      return JSON.parse(raw) as MockDb;
    } catch {
      // Unreadable: fall through and reseed.
    }
  }
  const db = seed();
  save(db);
  return db;
}

function save(db: MockDb): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

export function resetMockData(): void {
  save(seed());
}

/** Same as db/seeds/short_lived_listing.sql: a listing that expires in 3 minutes. */
export function addShortLivedListing(): void {
  const db = load();
  const now = Date.now();
  db.listings.push({
    id: db.nextId.listing++,
    providerId: 2,
    locationId: 1,
    title: 'Demo: sandwich platter (expires in 3 min)',
    description: 'Short-lived listing for the expiry demo.',
    quantityOffered: 5,
    quantityAvailable: 5,
    pickupStart: iso(now - MINUTE),
    pickupEnd: iso(now + 3 * MINUTE),
    imageUrl: null,
    allowCancellation: true,
    status: 'ACTIVE',
    createdAt: iso(now),
    updatedAt: iso(now),
  });
  save(db);
}

// ---- rules -----------------------------------------------------------------

const OPEN: Listing['status'][] = ['ACTIVE', 'FULLY_RESERVED'];

/**
 * Same effect as the expiry Lambda: only ACTIVE/FULLY_RESERVED rows past
 * pickupEnd change, only their status changes, and re-running does nothing.
 */
function expireDueListings(db: MockDb, now: number): void {
  for (const l of db.listings) {
    if (OPEN.includes(l.status) && Date.parse(l.pickupEnd) <= now) {
      l.status = 'EXPIRED';
      l.updatedAt = iso(now);
    }
  }
}

/** Same as the database trigger: ACTIVE <-> FULLY_RESERVED follows availability. */
function syncStatus(l: StoredListing, now: number): void {
  if (l.status === 'ACTIVE' && l.quantityAvailable === 0) l.status = 'FULLY_RESERVED';
  else if (l.status === 'FULLY_RESERVED' && l.quantityAvailable > 0) l.status = 'ACTIVE';
  l.updatedAt = iso(now);
}

function requireRole(...roles: Role[]) {
  const user = getActingUser();
  if (!roles.includes(user.role)) {
    throw new ApiError(403, 'FORBIDDEN', 'Your account is not allowed to do that.');
  }
  return user;
}

function findListing(db: MockDb, id: Id): StoredListing {
  const l = db.listings.find((x) => x.id === id);
  if (!l) throw new ApiError(404, 'NOT_FOUND', 'That listing no longer exists.');
  return l;
}

function findReservation(db: MockDb, id: Id): StoredReservation {
  const r = db.reservations.find((x) => x.id === id);
  if (!r) throw new ApiError(404, 'NOT_FOUND', 'That reservation no longer exists.');
  return r;
}

const invalid = (message: string) => new ApiError(400, 'VALIDATION_ERROR', message);

function validateInput(db: MockDb, input: Partial<ListingInput>, now: number): void {
  if (input.title !== undefined) {
    const t = input.title.trim();
    if (t.length < 1 || t.length > 120) throw invalid('Title must be 1 to 120 characters.');
  }
  if (input.description !== undefined && input.description.length > 2000) {
    throw invalid('Description must be 2000 characters or fewer.');
  }
  if (input.quantityOffered !== undefined && (!Number.isInteger(input.quantityOffered) || input.quantityOffered < 1)) {
    throw invalid('Quantity must be a whole number of at least 1.');
  }
  if (input.locationId !== undefined && !db.locations.some((l) => l.id === input.locationId)) {
    throw invalid('Unknown pickup location.');
  }
  if (input.pickupEnd !== undefined && Date.parse(input.pickupEnd) <= now) {
    throw invalid('The pickup deadline must be in the future.');
  }
}

// ---- shaping ---------------------------------------------------------------

function toListing(db: MockDb, l: StoredListing): Listing {
  return {
    ...l,
    providerName: demoUserName(l.providerId),
    locationName: db.locations.find((x) => x.id === l.locationId)?.name ?? 'Unknown location',
  };
}

function toReservation(r: StoredReservation): Reservation {
  return { ...r, recipientName: demoUserName(r.recipientId) };
}

/** One simulated request: load, expire, apply, save, return a copy. */
async function run<T>(fn: (db: MockDb, now: number) => T): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
  const db = load();
  const now = Date.now();
  expireDueListings(db, now);
  const result = fn(db, now);
  save(db);
  return structuredClone(result);
}

// ---- API -------------------------------------------------------------------

export const mockApi: Api = {
  listLocations: () => run((db) => db.locations),

  // v_active_listings: ACTIVE, something left, deadline in the future.
  listListings: (filters: ListingFilters = {}) =>
    run((db, now) => {
      const at = filters.availableAt ? Date.parse(filters.availableAt) : null;
      return db.listings
        .filter((l) => l.status === 'ACTIVE' && l.quantityAvailable > 0 && Date.parse(l.pickupEnd) > now)
        .filter((l) => filters.locationId === undefined || l.locationId === filters.locationId)
        .filter((l) => at === null || (Date.parse(l.pickupStart) <= at && at < Date.parse(l.pickupEnd)))
        .sort((a, b) => Date.parse(a.pickupEnd) - Date.parse(b.pickupEnd))
        .map((l) => toListing(db, l));
    }),

  getListing: (id) => run((db) => toListing(db, findListing(db, id))),

  createListing: (input) =>
    run((db, now) => {
      const user = requireRole('PROVIDER', 'ADMIN');
      validateInput(db, input, now);
      if (Date.parse(input.pickupEnd) <= Date.parse(input.pickupStart)) {
        throw invalid('Pickup must end after it starts.');
      }
      const l: StoredListing = {
        id: db.nextId.listing++,
        providerId: user.id,
        ...input,
        title: input.title.trim(),
        description: input.description.trim(),
        quantityAvailable: input.quantityOffered,
        status: 'ACTIVE',
        createdAt: iso(now),
        updatedAt: iso(now),
      };
      db.listings.push(l);
      return toListing(db, l);
    }),

  updateListing: (id, update: ListingUpdate) =>
    run((db, now) => {
      const user = requireRole('PROVIDER', 'ADMIN');
      const l = findListing(db, id);
      if (user.role !== 'ADMIN' && l.providerId !== user.id) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only change your own listings.');
      }
      if (!OPEN.includes(l.status)) {
        throw new ApiError(409, 'LISTING_NOT_ACTIVE', `This listing is ${l.status.toLowerCase().replace('_', ' ')} and can no longer be changed.`);
      }

      const { status, ...fields } = update;
      validateInput(db, fields, now);
      const start = Date.parse(fields.pickupStart ?? l.pickupStart);
      const end = Date.parse(fields.pickupEnd ?? l.pickupEnd);
      if (end <= start) throw invalid('Pickup must end after it starts.');

      const held = l.quantityOffered - l.quantityAvailable;
      if (fields.quantityOffered !== undefined && fields.quantityOffered < held) {
        throw new ApiError(409, 'QUANTITY_BELOW_RESERVED', `Quantity can't be lower than the ${held} portions already reserved.`);
      }

      Object.assign(l, fields);
      l.quantityAvailable = l.quantityOffered - held;
      syncStatus(l, now);

      if (status === 'CANCELLED') {
        l.status = 'CANCELLED';
        for (const r of db.reservations) {
          if (r.listingId === l.id && r.status === 'RESERVED') {
            r.status = 'CANCELLED';
            r.updatedAt = iso(now);
          }
        }
      } else if (status === 'COMPLETED') {
        l.status = 'COMPLETED';
      }
      return toListing(db, l);
    }),

  createReservation: (listingId, quantity) =>
    run((db, now) => {
      const user = requireRole('RECIPIENT');
      if (!Number.isInteger(quantity) || quantity < 1) throw invalid('Reserve at least 1 portion.');
      const l = findListing(db, listingId);
      // The real API does this check-and-decrement in one UPDATE ... WHERE.
      if (l.status !== 'ACTIVE' || Date.parse(l.pickupEnd) <= now) {
        throw new ApiError(409, 'LISTING_NOT_ACTIVE', 'This listing is no longer taking reservations.');
      }
      if (quantity > l.quantityAvailable) {
        throw new ApiError(409, 'INSUFFICIENT_QUANTITY', `Only ${l.quantityAvailable} portion${l.quantityAvailable === 1 ? '' : 's'} left.`);
      }
      l.quantityAvailable -= quantity;
      syncStatus(l, now);

      const r: StoredReservation = {
        id: db.nextId.reservation++,
        listingId,
        recipientId: user.id,
        quantity,
        status: 'RESERVED',
        createdAt: iso(now),
        updatedAt: iso(now),
      };
      db.reservations.push(r);
      return { reservation: toReservation(r), listing: toListing(db, l) };
    }),

  cancelReservation: (id) =>
    run((db, now) => {
      const user = requireRole('RECIPIENT', 'ADMIN');
      const r = findReservation(db, id);
      if (user.role !== 'ADMIN' && r.recipientId !== user.id) {
        throw new ApiError(404, 'NOT_FOUND', 'That reservation no longer exists.');
      }
      const l = findListing(db, r.listingId);
      if (r.status !== 'RESERVED' || !l.allowCancellation || Date.parse(l.pickupEnd) <= now) {
        throw new ApiError(
          409,
          'CANCELLATION_NOT_ALLOWED',
          !l.allowCancellation
            ? 'This cafeteria does not allow cancellations for this listing.'
            : r.status !== 'RESERVED'
              ? 'This reservation can no longer be cancelled.'
              : 'The pickup deadline has passed.',
        );
      }
      r.status = 'CANCELLED';
      r.updatedAt = iso(now);
      if (l.status !== 'CANCELLED') {
        l.quantityAvailable += r.quantity;
        syncStatus(l, now);
      }
    }),

  recordHandoff: (id, status: HandoffStatus) =>
    run((db, now) => {
      const user = requireRole('PROVIDER', 'ADMIN');
      const r = findReservation(db, id);
      const l = findListing(db, r.listingId);
      if (user.role !== 'ADMIN' && l.providerId !== user.id) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only update reservations on your own listings.');
      }
      if (r.status !== 'RESERVED') {
        throw new ApiError(409, 'RESERVATION_NOT_OPEN', 'Only open reservations can be updated.');
      }
      r.status = status;
      r.updatedAt = iso(now);
      return toReservation(r);
    }),

  myReservations: () =>
    run((db) => {
      const user = requireRole('RECIPIENT');
      return db.reservations
        .filter((r) => r.recipientId === user.id)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map<ReservationWithListing>((r) => ({
          ...toReservation(r),
          listing: toListing(db, findListing(db, r.listingId)),
        }));
    }),

  providerListings: () =>
    run((db) => {
      const user = requireRole('PROVIDER', 'ADMIN');
      return db.listings
        .filter((l) => user.role === 'ADMIN' || l.providerId === user.id)
        .sort((a, b) => Date.parse(b.pickupEnd) - Date.parse(a.pickupEnd))
        .map<ProviderListing>((l) => ({
          ...toListing(db, l),
          reservations: db.reservations
            .filter((r) => r.listingId === l.id)
            .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
            .map(toReservation),
        }));
    }),

  // v_impact_totals
  impact: () =>
    run((db, now): ImpactTotals => {
      requireRole('ADMIN');
      const sumRes = (statuses: ReservationStatus[]) =>
        db.reservations.filter((r) => statuses.includes(r.status)).reduce((s, r) => s + r.quantity, 0);
      const sumAvail = (ls: StoredListing[]) => ls.reduce((s, l) => s + l.quantityAvailable, 0);
      return {
        portionsListed: db.listings.filter((l) => l.status !== 'CANCELLED').reduce((s, l) => s + l.quantityOffered, 0),
        portionsReserved: sumRes(['RESERVED', 'COLLECTED', 'NO_SHOW']),
        portionsCollected: sumRes(['COLLECTED']),
        portionsNoShow: sumRes(['NO_SHOW']),
        portionsExpired: sumAvail(db.listings.filter((l) => l.status === 'EXPIRED')),
        portionsAvailableNow: sumAvail(
          db.listings.filter((l) => l.status === 'ACTIVE' && l.quantityAvailable > 0 && Date.parse(l.pickupEnd) > now),
        ),
      };
    }),
};
