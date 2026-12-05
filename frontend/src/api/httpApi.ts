import { getActingUser } from '../auth/demoUsers';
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
} from './types';

export function createHttpApi(baseUrl: string): Api {
  const root = baseUrl.replace(/\/+$/, '');

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${root}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          // Demo identity until authentication is decided (PRD section 5).
          'X-Demo-User-Id': getActingUser().id,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection and try again.');
    }

    if (res.status === 204) return undefined as T;

    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      const err = payload?.error;
      throw new ApiError(
        res.status,
        err?.code ?? 'HTTP_ERROR',
        err?.message ?? `Request failed (${res.status}).`,
      );
    }
    return payload as T;
  }

  return {
    listLocations: () => request<Location[]>('GET', '/locations'),

    listListings: (filters: ListingFilters = {}) => {
      const q = new URLSearchParams();
      if (filters.locationId) q.set('locationId', filters.locationId);
      if (filters.availableAt) q.set('availableAt', filters.availableAt);
      const qs = q.toString();
      return request<Listing[]>('GET', `/listings${qs ? `?${qs}` : ''}`);
    },

    getListing: (id) => request<Listing>('GET', `/listings/${encodeURIComponent(id)}`),

    createListing: (input: ListingInput) => request<Listing>('POST', '/listings', input),

    updateListing: (id: string, update: ListingUpdate) =>
      request<Listing>('PATCH', `/listings/${encodeURIComponent(id)}`, update),

    createReservation: (listingId, quantity) =>
      request<Reservation>('POST', `/listings/${encodeURIComponent(listingId)}/reservations`, { quantity }),

    cancelReservation: (id) =>
      request<Reservation>('DELETE', `/reservations/${encodeURIComponent(id)}`),

    markCollected: (id) =>
      request<Reservation>('PATCH', `/reservations/${encodeURIComponent(id)}`, { status: 'COLLECTED' }),

    myReservations: () => request<ReservationWithListing[]>('GET', '/me/reservations'),

    providerListings: () => request<ProviderListing[]>('GET', '/provider/listings'),

    impact: () => request<ImpactTotals>('GET', '/admin/impact'),
  };
}
