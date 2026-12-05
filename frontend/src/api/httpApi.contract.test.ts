// Contract test: the real frontend client against a running backend API on a
// freshly seeded database (db/seeds/demo_seed.sql). Skipped unless FRN_API_URL
// is set. The demo checklist (docs/demo-checklist.md, section 1) explains each ID.
//
//   FRN_API_URL=http://localhost:8080 npx vitest run src/api/httpApi.contract.test.ts
import { describe, expect, it } from 'vitest';
import { setActingUser } from '../auth/demoUsers';
import { createHttpApi } from './httpApi';

// Read through globalThis: the app's tsconfig has no Node types, and tests run in Node.
const url = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.FRN_API_URL;
const ADMIN = 1, NORTH_KITCHEN = 2, ALEX = 4, SAM = 5;
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

describe.skipIf(!url)('frontend client against the real API (fresh demo seed)', () => {
  const api = createHttpApi(url ?? '');

  it('browse shows the seeded listings with every field the UI needs', async () => {
    setActingUser(SAM);
    const list = await api.listListings();
    expect(list.map((l) => l.id).sort()).toEqual([1, 2]);
    const wraps = list.find((l) => l.id === 1)!;
    expect(wraps).toMatchObject({
      title: 'Veggie wraps', providerId: NORTH_KITCHEN, providerName: 'North Hall Kitchen',
      locationId: 1, locationName: 'North Hall Dining', quantityOffered: 20, quantityAvailable: 17,
      allowCancellation: true, status: 'ACTIVE',
    });
    expect((await api.listLocations()).map((l) => l.name)).toContain('Riverside Cafe');
    expect((await api.listListings({ locationId: 2 })).map((l) => l.id)).toEqual([2]);
  });

  it('A1: provider publishes a listing and it appears in browse', async () => {
    setActingUser(NORTH_KITCHEN);
    const created = await api.createListing({
      title: 'Contract-test rice bowls', description: 'Created by the contract test', quantityOffered: 4,
      locationId: 1, pickupStart: inHours(0), pickupEnd: inHours(2), imageUrl: null, allowCancellation: true,
    });
    expect(created).toMatchObject({ providerId: NORTH_KITCHEN, quantityAvailable: 4, status: 'ACTIVE' });
    expect((await api.listListings()).some((l) => l.id === created.id)).toBe(true);
    const cancelled = await api.updateListing(created.id, { status: 'CANCELLED' });
    expect(cancelled.status).toBe('CANCELLED');
  });

  it('A2/A3/A4: reserve, over-reserve, cancel', async () => {
    setActingUser(SAM);
    const { reservation, listing } = await api.createReservation(1, 2);
    expect(listing.quantityAvailable).toBe(15);
    expect(reservation).toMatchObject({ listingId: 1, recipientId: SAM, status: 'RESERVED' });
    await expect(api.createReservation(1, 99)).rejects.toMatchObject({ status: 409, code: 'INSUFFICIENT_QUANTITY' });
    expect((await api.getListing(1)).quantityAvailable).toBe(15);
    expect((await api.myReservations()).some((r) => r.id === reservation.id && r.listing.id === 1)).toBe(true);
    await api.cancelReservation(reservation.id);
    expect((await api.getListing(1)).quantityAvailable).toBe(17);
  });

  it('A4b: cancelling is refused where the listing does not allow it', async () => {
    setActingUser(ALEX);
    await expect(api.cancelReservation(4)).rejects.toMatchObject({ status: 409, code: 'CANCELLATION_NOT_ALLOWED' });
  });

  it('provider dashboard shows reservations with recipient names', async () => {
    setActingUser(NORTH_KITCHEN);
    const own = await api.providerListings();
    expect(own.every((l) => l.providerId === NORTH_KITCHEN)).toBe(true);
    const wraps = own.find((l) => l.id === 1)!;
    expect(wraps.reservations.find((r) => r.id === 1)).toMatchObject({ recipientId: ALEX, recipientName: 'Alex (demo student)' });
  });

  it('A7/A7b: impact totals are admin-only and match the seed', async () => {
    setActingUser(ALEX);
    await expect(api.impact()).rejects.toMatchObject({ status: 403 });
    setActingUser(ADMIN);
    const t = await api.impact();
    expect(t).toMatchObject({ portionsListed: 72, portionsReserved: 27, portionsCollected: 12, portionsNoShow: 2 });
    expect([11, 20]).toContain(t.portionsExpired); // 20 once the expiry Lambda has run
  });
});
