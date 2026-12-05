// These mirror the acceptance checks in docs/demo-checklist.md, so demo mode
// and the real API are expected to behave the same way.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActingUser } from '../auth/demoUsers';
import { addShortLivedListing, mockApi, resetMockData } from './mockApi';

const ADMIN = 1, NORTH_KITCHEN = 2, RIVERSIDE = 3, ALEX = 4, SAM = 5;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-05T12:00:00Z'));
  resetMockData();
  setActingUser(SAM);
});

describe('mock API matches the database checklist', () => {
  it('A1: a provider publishes and the listing appears in browse', async () => {
    setActingUser(NORTH_KITCHEN);
    const l = await mockApi.createListing({
      title: 'Rice bowls', description: '', quantityOffered: 4, locationId: 1,
      pickupStart: '2026-12-05T12:00:00Z', pickupEnd: '2026-12-05T14:00:00Z',
      imageUrl: null, allowCancellation: true,
    });
    expect(l).toMatchObject({ id: 8, providerId: NORTH_KITCHEN, quantityAvailable: 4, status: 'ACTIVE' });
    expect((await mockApi.listListings()).map((x) => x.id)).toContain(8);
  });

  it('A2: reserving returns the updated listing (17 -> 15)', async () => {
    const { reservation, listing } = await mockApi.createReservation(1, 2);
    expect(reservation).toMatchObject({ listingId: 1, recipientId: SAM, quantity: 2, status: 'RESERVED' });
    expect(listing.quantityAvailable).toBe(15);
  });

  it('A3: over-reservation is rejected and availability is unchanged', async () => {
    await expect(mockApi.createReservation(1, 99)).rejects.toMatchObject({ status: 409, code: 'INSUFFICIENT_QUANTITY' });
    expect((await mockApi.getListing(1)).quantityAvailable).toBe(17);
  });

  it('the last portions flip the listing to FULLY_RESERVED, and cancelling flips it back', async () => {
    const { reservation, listing } = await mockApi.createReservation(2, 8);
    expect(listing).toMatchObject({ quantityAvailable: 0, status: 'FULLY_RESERVED' });
    await mockApi.cancelReservation(reservation.id);
    expect(await mockApi.getListing(2)).toMatchObject({ quantityAvailable: 8, status: 'ACTIVE' });
  });

  it('A4b: cancelling is refused where the listing disallows it', async () => {
    setActingUser(ALEX);
    await expect(mockApi.cancelReservation(4)).rejects.toMatchObject({ status: 409, code: 'CANCELLATION_NOT_ALLOWED' });
  });

  it('A5/A6: past-deadline listings expire, only once, and leave browse', async () => {
    expect((await mockApi.getListing(7)).status).toBe('EXPIRED');
    expect((await mockApi.listListings()).map((l) => l.id)).toEqual([1, 2]);

    addShortLivedListing();
    expect((await mockApi.listListings()).map((l) => l.id)).toContain(8);
    vi.setSystemTime(Date.parse('2026-12-05T12:04:00Z'));
    expect((await mockApi.listListings()).map((l) => l.id)).not.toContain(8);
    expect((await mockApi.getListing(8)).status).toBe('EXPIRED');
  });

  it('A7: impact totals match the seed after the first expiry run', async () => {
    setActingUser(ADMIN);
    expect(await mockApi.impact()).toEqual({
      portionsListed: 72,
      portionsReserved: 27,
      portionsCollected: 12,
      portionsNoShow: 2,
      portionsExpired: 20,
      portionsAvailableNow: 25,
    });
  });

  it('A7b and ownership: roles are enforced', async () => {
    setActingUser(ALEX);
    await expect(mockApi.impact()).rejects.toMatchObject({ status: 403 });
    setActingUser(RIVERSIDE);
    await expect(mockApi.updateListing(1, { title: 'x' })).rejects.toMatchObject({ status: 403 });
  });

  it('providers cannot drop quantity below what is reserved', async () => {
    setActingUser(NORTH_KITCHEN);
    await expect(mockApi.updateListing(1, { quantityOffered: 2 })).rejects.toMatchObject({ code: 'QUANTITY_BELOW_RESERVED' });
    expect(await mockApi.updateListing(1, { quantityOffered: 3 })).toMatchObject({ quantityAvailable: 0, status: 'FULLY_RESERVED' });
  });

  it('providers record collected and no-show handoffs', async () => {
    setActingUser(NORTH_KITCHEN);
    expect(await mockApi.recordHandoff(1, 'COLLECTED')).toMatchObject({ status: 'COLLECTED' });
    expect(await mockApi.recordHandoff(4, 'NO_SHOW')).toMatchObject({ status: 'NO_SHOW' });
    await expect(mockApi.recordHandoff(1, 'NO_SHOW')).rejects.toMatchObject({ status: 409 });
    await expect(mockApi.recordHandoff(3, 'COLLECTED')).rejects.toMatchObject({ status: 403 });
  });
});
