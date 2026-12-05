// In-browser stand-in for the backend so the frontend can be built and
// demoed before the real API is deployed. It follows the PRD rules
// (sections 7 and 9) so the UI exercises the same success and error paths:
// no overselling, edits cannot go below reserved quantity, cancellation only
// before the deadline, and past-deadline listings expire.
//
// Data lives in localStorage so it survives a page reload. Use
// resetMockData() (the "Reset demo data" button) to start over.

import { DEMO_USERS, getActingUser } from '../auth/demoUsers';
import {
  ApiError,
  type Api,
  type ImpactTotals,
  type Listing,
  type ListingFilters,
  type ListingInput,
  type ListingUpdate,
  type Location,
  type ProviderListing,
  type Reservation,
  type ReservationWithListing,
  type Role,
} from './types';

type StoredListing = Omit<Listing, 'providerName' | 'locationName'>;
type StoredReservation = Omit<Reservation, 'recipientName'>;

interface MockDb {
  locations: Location[];
  listings: StoredListing[];
  reservations: StoredReservation[];
}

const STORAGE_KEY = 'frn.mockDb.v1';
const LATENCY_MS = 250;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function seed(now = Date.now()): MockDb {
  const created = iso(now - 2 * HOUR);
  const listing = (
    l: Omit<StoredListing, 'createdAt' | 'updatedAt' | 'imageUrl'>,
  ): StoredListing => ({ ...l, imageUrl: null, createdAt: created, updatedAt: created });
  const reservation = (
    r: Omit<StoredReservation, 'createdAt' | 'updatedAt'>,
  ): StoredReservation => ({ ...r, createdAt: created, updatedAt: created });

  return {
    locations: [
      { id: 'loc-north', name: 'North Hall Cafeteria', description: 'Ground floor, pickup counter by the east doors' },
      { id: 'loc-eng', name: 'Engineering Café', description: 'Engineering building, level 1' },
      { id: 'loc-lib', name: 'Library Commons', description: 'Kiosk next to the main entrance' },
    ],
    listings: [
      listing({
        id: 'lst-biryani', providerId: 'u-provider-1', locationId: 'loc-north',
        title: 'Vegetable biryani trays', description: 'Leftover lunch service trays, packed in single portions. Contains nuts.',
        quantityOffered: 20, quantityAvailable: 14,
        pickupStart: iso(now - 30 * MINUTE), pickupEnd: iso(now + 2 * HOUR), status: 'ACTIVE',
      }),
      listing({
        id: 'lst-bagels', providerId: 'u-provider-2', locationId: 'loc-eng',
        title: 'Bagels and cream cheese', description: 'Morning bake surplus. Plain and sesame.',
        quantityOffered: 12, quantityAvailable: 12,
        pickupStart: iso(now + 1 * HOUR), pickupEnd: iso(now + 4 * HOUR), status: 'ACTIVE',
      }),
      listing({
        id: 'lst-fruit', providerId: 'u-provider-1', locationId: 'loc-lib',
        title: 'Fruit cups (short-lived demo listing)', description: 'Expires a few minutes after the demo data is loaded, to show the expiry job.',
        quantityOffered: 8, quantityAvailable: 8,
        pickupStart: iso(now - 10 * MINUTE), pickupEnd: iso(now + 3 * MINUTE), status: 'ACTIVE',
      }),
      listing({
        id: 'lst-pasta', providerId: 'u-provider-2', locationId: 'loc-eng',
        title: 'Pasta salad', description: 'Vegetarian pasta salad boxes.',
        quantityOffered: 5, quantityAvailable: 0,
        pickupStart: iso(now - 1 * HOUR), pickupEnd: iso(now + 90 * MINUTE), status: 'FULLY_RESERVED',
      }),
      listing({
        id: 'lst-soup', providerId: 'u-provider-1', locationId: 'loc-north',
        title: 'Tomato soup', description: 'Yesterday\'s soup of the day.',
        quantityOffered: 10, quantityAvailable: 3,
        pickupStart: iso(now - 26 * HOUR), pickupEnd: iso(now - 24 * HOUR), status: 'EXPIRED',
      }),
      listing({
        id: 'lst-sandwich', providerId: 'u-provider-2', locationId: 'loc-lib',
        title: 'Assorted sandwiches', description: 'Event catering surplus.',
        quantityOffered: 15, quantityAvailable: 0,
        pickupStart: iso(now - 50 * HOUR), pickupEnd: iso(now - 48 * HOUR), status: 'COMPLETED',
      }),
    ],
    reservations: [
      reservation({ id: 'res-1', listingId: 'lst-biryani', recipientId: 'u-recipient-1', quantity: 4, status: 'RESERVED' }),
      reservation({ id: 'res-2', listingId: 'lst-biryani', recipientId: 'u-recipient-2', quantity: 2, status: 'COLLECTED' }),
      reservation({ id: 'res-3', listingId: 'lst-pasta', recipientId: 'u-recipient-1', quantity: 5, status: 'RESERVED' }),
      reservation({ id: 'res-4', listingId: 'lst-soup', recipientId: 'u-recipient-2', quantity: 7, status: 'COLLECTED' }),
      reservation({ id: 'res-5', listingId: 'lst-sandwich', recipientId: 'u-recipient-1', quantity: 5, status: 'COLLECTED' }),
      reservation({ id: 'res-6', listingId: 'lst-sandwich', recipientId: 'u-recipient-2', quantity: 10, status: 'COLLECTED' }),
    ],
  };
}

function load(): MockDb {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      return JSON.parse(raw) as MockDb;
    } catch {
      // Fall through and reseed if the stored data is unreadable.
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

// ---- rules -----------------------------------------------------------------

/** Same effect as the scheduled expiry Lambda: idempotent, only touches open listings. */
function expireDueListings(db: MockDb, now: number): void {
  for (const l of db.listings) {
    if ((l.status === 'ACTIVE' || l.status === 'FULLY_RESERVED') && Date.parse(l.pickupEnd) <= now) {
      l.status = 'EXPIRED';
      l.updatedAt = iso(now);
    }
  }
}

function heldQuantity(db: MockDb, listingId: string): number {
  return db.reservations
    .filter((r) => r.listingId === listingId && (r.status === 'RESERVED' || r.status === 'COLLECTED'))
    .reduce((sum, r) => sum + r.quantity, 0);
}

function requireRole(...roles: Role[]) {
  const user = getActingUser();
  if (!roles.includes(user.role)) {
    throw new ApiError(403, 'FORBIDDEN', 'Your account is not allowed to do that.');
  }
  return user;
}

function findListing(db: MockDb, id: string): StoredListing {
  const l = db.listings.find((x) => x.id === id);
  if (!l) throw new ApiError(404, 'NOT_FOUND', 'That listing no longer exists.');
  return l;
}

function findReservation(db: MockDb, id: string): StoredReservation {
  const r = db.reservations.find((x) => x.id === id);
  if (!r) throw new ApiError(404, 'NOT_FOUND', 'That reservation no longer exists.');
  return r;
}

function validateInput(db: MockDb, input: Partial<ListingInput>, now: number): void {
  if (input.title !== undefined && !input.title.trim()) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Title is required.');
  }
  if (input.quantityOffered !== undefined && (!Number.isInteger(input.quantityOffered) || input.quantityOffered < 1)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Quantity must be a whole number of at least 1.');
  }
  if (input.locationId !== undefined && !db.locations.some((l) => l.id === input.locationId)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown pickup location.');
  }
  if (input.pickupEnd !== undefined && Date.parse(input.pickupEnd) <= now) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'The pickup deadline must be in the future.');
  }
}

// ---- shaping ---------------------------------------------------------------

function nameOf(userId: string): string {
  return DEMO_USERS.find((u) => u.id === userId)?.displayName ?? 'Unknown user';
}

function toListing(db: MockDb, l: StoredListing): Listing {
  return {
    ...l,
    providerName: nameOf(l.providerId),
    locationName: db.locations.find((x) => x.id === l.locationId)?.name ?? 'Unknown location',
  };
}

function toReservation(r: StoredReservation): Reservation {
  return { ...r, recipientName: nameOf(r.recipientId) };
}

/** Runs one simulated request: load, expire, apply, save, return a copy. */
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

  listListings: (filters: ListingFilters = {}) =>
    run((db, now) => {
      const at = filters.availableAt ? Date.parse(filters.availableAt) : null;
      return db.listings
        .filter((l) => l.status === 'ACTIVE' && l.quantityAvailable > 0 && Date.parse(l.pickupEnd) > now)
        .filter((l) => !filters.locationId || l.locationId === filters.locationId)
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
        throw new ApiError(400, 'VALIDATION_ERROR', 'Pickup must end after it starts.');
      }
      const l: StoredListing = {
        id: `lst-${crypto.randomUUID()}`,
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
      if (l.status !== 'ACTIVE' && l.status !== 'FULLY_RESERVED') {
        throw new ApiError(409, 'LISTING_CLOSED', `This listing is ${l.status.toLowerCase().replace('_', ' ')} and can no longer be changed.`);
      }

      const { status, ...fields } = update;
      validateInput(db, fields, now);
      const start = Date.parse(fields.pickupStart ?? l.pickupStart);
      const end = Date.parse(fields.pickupEnd ?? l.pickupEnd);
      if (end <= start) throw new ApiError(400, 'VALIDATION_ERROR', 'Pickup must end after it starts.');

      const held = heldQuantity(db, l.id);
      if (fields.quantityOffered !== undefined && fields.quantityOffered < held) {
        throw new ApiError(409, 'QUANTITY_BELOW_RESERVED', `Quantity cannot be lower than the ${held} portions already reserved.`);
      }

      Object.assign(l, fields);
      l.quantityAvailable = l.quantityOffered - held;
      l.status = l.quantityAvailable === 0 ? 'FULLY_RESERVED' : 'ACTIVE';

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
      l.updatedAt = iso(now);
      return toListing(db, l);
    }),

  createReservation: (listingId, quantity) =>
    run((db, now) => {
      const user = requireRole('RECIPIENT');
      if (!Number.isInteger(quantity) || quantity < 1) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Reserve at least 1 portion.');
      }
      const l = findListing(db, listingId);
      if (l.status !== 'ACTIVE') {
        throw new ApiError(409, 'LISTING_UNAVAILABLE', 'This listing is no longer taking reservations.');
      }
      // The real API must do this check-and-decrement atomically in SQL.
      if (quantity > l.quantityAvailable) {
        throw new ApiError(409, 'INSUFFICIENT_QUANTITY', `Only ${l.quantityAvailable} portion${l.quantityAvailable === 1 ? '' : 's'} left.`);
      }
      l.quantityAvailable -= quantity;
      if (l.quantityAvailable === 0) l.status = 'FULLY_RESERVED';
      l.updatedAt = iso(now);

      const r: StoredReservation = {
        id: `res-${crypto.randomUUID()}`,
        listingId,
        recipientId: user.id,
        quantity,
        status: 'RESERVED',
        createdAt: iso(now),
        updatedAt: iso(now),
      };
      db.reservations.push(r);
      return toReservation(r);
    }),

  cancelReservation: (id) =>
    run((db, now) => {
      const user = requireRole('RECIPIENT', 'ADMIN');
      const r = findReservation(db, id);
      if (user.role !== 'ADMIN' && r.recipientId !== user.id) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only cancel your own reservations.');
      }
      if (r.status !== 'RESERVED') {
        throw new ApiError(409, 'RESERVATION_CLOSED', 'This reservation can no longer be cancelled.');
      }
      const l = findListing(db, r.listingId);
      if (Date.parse(l.pickupEnd) <= now) {
        throw new ApiError(409, 'PAST_DEADLINE', 'The pickup deadline has passed.');
      }
      r.status = 'CANCELLED';
      r.updatedAt = iso(now);
      if (l.status === 'ACTIVE' || l.status === 'FULLY_RESERVED') {
        l.quantityAvailable += r.quantity;
        l.status = 'ACTIVE';
        l.updatedAt = iso(now);
      }
      return toReservation(r);
    }),

  markCollected: (id) =>
    run((db, now) => {
      const user = requireRole('PROVIDER', 'ADMIN');
      const r = findReservation(db, id);
      const l = findListing(db, r.listingId);
      if (user.role !== 'ADMIN' && l.providerId !== user.id) {
        throw new ApiError(403, 'FORBIDDEN', 'You can only update reservations on your own listings.');
      }
      if (r.status !== 'RESERVED') {
        throw new ApiError(409, 'RESERVATION_CLOSED', 'Only open reservations can be marked collected.');
      }
      r.status = 'COLLECTED';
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
          reservations: db.reservations.filter((r) => r.listingId === l.id).map(toReservation),
        }));
    }),

  impact: () =>
    run((db): ImpactTotals => {
      requireRole('ADMIN');
      const sumRes = (status: Reservation['status'][]) =>
        db.reservations.filter((r) => status.includes(r.status)).reduce((s, r) => s + r.quantity, 0);
      return {
        portionsListed: db.listings.filter((l) => l.status !== 'CANCELLED').reduce((s, l) => s + l.quantityOffered, 0),
        portionsReserved: sumRes(['RESERVED', 'COLLECTED']),
        portionsCollected: sumRes(['COLLECTED']),
        portionsExpired: db.listings.filter((l) => l.status === 'EXPIRED').reduce((s, l) => s + l.quantityAvailable, 0),
      };
    }),
};
