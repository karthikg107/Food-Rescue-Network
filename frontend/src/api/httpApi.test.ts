// The HTTP client against a fake fetch: checks the wire format of
// backend/docs/API.md is mapped to the UI's camelCase shapes and back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setActingUser } from '../auth/demoUsers';
import { createHttpApi } from './httpApi';

const wireListing = {
  id: 1, title: 'Veggie wraps', description: null, status: 'ACTIVE',
  quantity_offered: 20, quantity_available: 17, quantity_reserved: 3,
  pickup_start: '2026-12-05T11:30:00.000Z', pickup_end: '2026-12-05T15:00:00.000Z',
  allow_cancellation: true,
  location: { id: 1, name: 'North Hall Dining', description: '' },
  provider: { id: 2, name: 'North Hall Kitchen' },
  image_key: null, image_url: null,
  created_at: '2026-12-05T11:15:00.000Z', updated_at: '2026-12-05T11:15:00.000Z',
};
const wireReservation = {
  id: 10, listing_id: 1, recipient_id: 5, quantity: 2, status: 'RESERVED',
  created_at: '2026-12-05T12:00:00.000Z', updated_at: '2026-12-05T12:00:00.000Z',
};

let fetchMock: ReturnType<typeof vi.fn>;
const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1)!;
  return { url: String(url), init: init as RequestInit, headers: (init as RequestInit).headers as Record<string, string> };
};

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  setActingUser(5);
});
afterEach(() => vi.unstubAllGlobals());

describe('http API client', () => {
  const api = createHttpApi('http://api.test/');

  it('sends the acting user\'s demo bearer token', async () => {
    fetchMock.mockReturnValueOnce(json(200, { data: [] }));
    await api.listListings();
    expect(lastCall().headers.Authorization).toBe('Bearer demo-sam');
    setActingUser(2);
    fetchMock.mockReturnValueOnce(json(200, { data: [] }));
    await api.providerListings();
    expect(lastCall().headers.Authorization).toBe('Bearer demo-north-kitchen');
  });

  it('maps listings to camelCase and filters to the backend query names', async () => {
    fetchMock.mockReturnValueOnce(json(200, { data: [wireListing], page: { limit: 100, offset: 0, has_more: false } }));
    const [l] = await api.listListings({ locationId: 1, availableAt: '2026-12-05T12:00:00.000Z' });
    const url = new URL(lastCall().url);
    expect(url.pathname).toBe('/listings');
    expect(url.searchParams.get('location_id')).toBe('1');
    expect(url.searchParams.get('pickup_before')).toBe('2026-12-05T12:00:00.000Z');
    expect(url.searchParams.get('pickup_after')).toBe('2026-12-05T12:00:00.000Z');
    expect(l).toEqual({
      id: 1, providerId: 2, providerName: 'North Hall Kitchen', locationId: 1, locationName: 'North Hall Dining',
      title: 'Veggie wraps', description: '', quantityOffered: 20, quantityAvailable: 17,
      pickupStart: '2026-12-05T11:30:00.000Z', pickupEnd: '2026-12-05T15:00:00.000Z',
      imageUrl: null, allowCancellation: true, status: 'ACTIVE',
      createdAt: '2026-12-05T11:15:00.000Z', updatedAt: '2026-12-05T11:15:00.000Z',
    });
  });

  it('sends listing input as snake_case and keeps a status-only PATCH partial', async () => {
    setActingUser(2);
    fetchMock.mockReturnValueOnce(json(201, { data: wireListing }));
    await api.createListing({
      title: 'Rice bowls', description: '', quantityOffered: 4, locationId: 1,
      pickupStart: '2026-12-05T12:00:00Z', pickupEnd: '2026-12-05T14:00:00Z',
      imageUrl: 'https://example.org/x.jpg', allowCancellation: false,
    });
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      title: 'Rice bowls', description: '', quantity_offered: 4, location_id: 1,
      pickup_start: '2026-12-05T12:00:00Z', pickup_end: '2026-12-05T14:00:00Z', allow_cancellation: false,
    });

    fetchMock.mockReturnValueOnce(json(200, { data: { ...wireListing, status: 'CANCELLED' } }));
    const closed = await api.updateListing(1, { status: 'CANCELLED' });
    expect(lastCall().init.method).toBe('PATCH');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ status: 'CANCELLED' });
    expect(closed.status).toBe('CANCELLED');
  });

  it('unwraps a reservation result and maps both halves', async () => {
    fetchMock.mockReturnValueOnce(json(201, { data: { reservation: wireReservation, listing: { ...wireListing, quantity_available: 15 } } }));
    const r = await api.createReservation(1, 2);
    expect(r.reservation).toMatchObject({ id: 10, listingId: 1, recipientId: 5, quantity: 2, status: 'RESERVED' });
    expect(r.listing.quantityAvailable).toBe(15);
  });

  it('maps my reservations, provider listings and impact totals', async () => {
    fetchMock.mockReturnValueOnce(json(200, { data: [{ ...wireReservation, can_cancel: true, listing: wireListing }] }));
    const [mine] = await api.myReservations();
    expect(mine).toMatchObject({ id: 10, listingId: 1, listing: { id: 1, locationName: 'North Hall Dining' } });

    fetchMock.mockReturnValueOnce(json(200, { data: [{ ...wireListing, reservations: [{ ...wireReservation, recipient_name: 'Sam' }] }] }));
    const [own] = await api.providerListings();
    expect(own.reservations[0]).toMatchObject({ id: 10, recipientName: 'Sam' });

    fetchMock.mockReturnValueOnce(json(200, { data: {
      label: 'Demo', portions_listed: 72, portions_reserved: 27, portions_collected: 12,
      portions_no_show: 2, portions_expired: 20, portions_available_now: 25,
    } }));
    expect(await api.impact()).toEqual({
      portionsListed: 72, portionsReserved: 27, portionsCollected: 12,
      portionsNoShow: 2, portionsExpired: 20, portionsAvailableNow: 25,
    });
  });

  it('turns error bodies into ApiError, with field details in the message', async () => {
    fetchMock.mockReturnValueOnce(json(409, { error: { code: 'INSUFFICIENT_QUANTITY', message: 'Only 17 portion(s) are left; you asked for 99.' } }));
    await expect(api.createReservation(1, 99)).rejects.toMatchObject({
      status: 409, code: 'INSUFFICIENT_QUANTITY', message: 'Only 17 portion(s) are left; you asked for 99.',
    });
    fetchMock.mockReturnValueOnce(json(400, { error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.',
      details: [{ field: 'pickup_end', message: 'Pickup deadline must be in the future.' }] } }));
    await expect(api.getListing(1)).rejects.toMatchObject({
      status: 400, message: 'Request validation failed. pickup_end: Pickup deadline must be in the future.',
    });
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(api.getListing(1)).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
  });
});
