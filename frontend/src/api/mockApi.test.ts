import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setActingUser } from '../auth/demoUsers';
import { mockApi, resetMockData } from './mockApi';
import { ApiError } from './types';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-05T12:00:00Z'));
  resetMockData();
  setActingUser('u-recipient-1');
});

describe('mock API rules', () => {
  it('reserves portions and lowers availability', async () => {
    await mockApi.createReservation('lst-biryani', 2);
    expect((await mockApi.getListing('lst-biryani')).quantityAvailable).toBe(12);
  });

  it('rejects reserving more than is left', async () => {
    await expect(mockApi.createReservation('lst-biryani', 15)).rejects.toMatchObject({
      status: 409,
      code: 'INSUFFICIENT_QUANTITY',
    });
  });

  it('marks a listing fully reserved, and cancelling restores it', async () => {
    const r = await mockApi.createReservation('lst-bagels', 12);
    expect((await mockApi.getListing('lst-bagels')).status).toBe('FULLY_RESERVED');
    await mockApi.cancelReservation(r.id);
    const l = await mockApi.getListing('lst-bagels');
    expect(l).toMatchObject({ status: 'ACTIVE', quantityAvailable: 12 });
  });

  it('expires listings after the deadline and hides them from browse', async () => {
    expect((await mockApi.listListings()).map((l) => l.id)).toContain('lst-fruit');
    vi.setSystemTime(Date.parse('2026-12-05T12:05:00Z'));
    expect((await mockApi.listListings()).map((l) => l.id)).not.toContain('lst-fruit');
    expect((await mockApi.getListing('lst-fruit')).status).toBe('EXPIRED');
  });

  it('does not let providers set quantity below what is reserved', async () => {
    setActingUser('u-provider-1');
    await expect(mockApi.updateListing('lst-biryani', { quantityOffered: 5 })).rejects.toBeInstanceOf(ApiError);
    const l = await mockApi.updateListing('lst-biryani', { quantityOffered: 6 });
    expect(l).toMatchObject({ quantityAvailable: 0, status: 'FULLY_RESERVED' });
  });

  it('enforces roles', async () => {
    await expect(mockApi.impact()).rejects.toMatchObject({ status: 403 });
    setActingUser('u-provider-2');
    await expect(mockApi.updateListing('lst-biryani', { title: 'x' })).rejects.toMatchObject({ status: 403 });
  });

  it('impact totals match the seed data', async () => {
    setActingUser('u-admin-1');
    expect(await mockApi.impact()).toEqual({
      portionsListed: 70,
      portionsReserved: 33,
      portionsCollected: 24,
      portionsExpired: 3,
    });
  });
});
