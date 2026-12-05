import { getActingUser } from '../auth/demoUsers';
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
  type ReservationResult,
  type ReservationWithListing,
} from './types';

/** Path segment for an ID taken from the URL or data. */
const seg = (id: Id) => encodeURIComponent(String(id));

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
          'X-Demo-User': String(getActingUser().id),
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
      if (filters.locationId !== undefined) q.set('locationId', String(filters.locationId));
      if (filters.availableAt) q.set('availableAt', filters.availableAt);
      const qs = q.toString();
      return request<Listing[]>('GET', `/listings${qs ? `?${qs}` : ''}`);
    },

    getListing: (id) => request<Listing>('GET', `/listings/${seg(id)}`),

    createListing: (input: ListingInput) => request<Listing>('POST', '/listings', input),

    updateListing: (id: Id, update: ListingUpdate) =>
      request<Listing>('PATCH', `/listings/${seg(id)}`, update),

    createReservation: (listingId, quantity) =>
      request<ReservationResult>('POST', `/listings/${seg(listingId)}/reservations`, { quantity }),

    cancelReservation: async (id) => {
      // The API may answer 200 with a body or 204 without one; either is success.
      await request<unknown>('DELETE', `/reservations/${seg(id)}`);
    },

    recordHandoff: (id: Id, status: HandoffStatus) =>
      request<Reservation>('PATCH', `/reservations/${seg(id)}`, { status }),

    myReservations: () => request<ReservationWithListing[]>('GET', '/me/reservations'),

    providerListings: () => request<ProviderListing[]>('GET', '/provider/listings'),

    impact: () => request<ImpactTotals>('GET', '/admin/impact'),
  };
}
