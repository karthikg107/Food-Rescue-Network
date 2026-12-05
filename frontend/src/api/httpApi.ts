import { DEMO_TOKENS, getActingUser } from '../auth/demoUsers';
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

// The backend (backend/docs/API.md) speaks snake_case and wraps every body in
// { "data": ... }. The UI works with the camelCase shapes in ./types. This file
// is the only place that knows both, so pages never see the wire format.

// ---------- wire shapes (backend/src/serialize.js) ----------

interface WireListing {
  id: Id;
  title: string;
  description: string | null;
  status: Listing['status'];
  quantity_offered: number;
  quantity_available: number;
  pickup_start: string;
  pickup_end: string;
  allow_cancellation: boolean;
  location: { id: Id; name: string; description: string | null };
  provider: { id: Id; name: string };
  image_url: string | null;
  created_at: string;
  updated_at: string;
}

interface WireReservation {
  id: Id;
  listing_id: Id;
  recipient_id: Id;
  recipient_name?: string;
  quantity: number;
  status: Reservation['status'];
  created_at: string;
  updated_at: string;
}

interface WireImpact {
  portions_listed: number;
  portions_reserved: number;
  portions_collected: number;
  portions_no_show: number;
  portions_expired: number;
  portions_available_now: number;
}

interface WireErrorDetail {
  field: string | null;
  message: string;
}

// ---------- mapping ----------

export function toListing(w: WireListing): Listing {
  return {
    id: w.id,
    providerId: w.provider.id,
    providerName: w.provider.name,
    locationId: w.location.id,
    locationName: w.location.name,
    title: w.title,
    description: w.description ?? '',
    quantityOffered: w.quantity_offered,
    quantityAvailable: w.quantity_available,
    pickupStart: w.pickup_start,
    pickupEnd: w.pickup_end,
    imageUrl: w.image_url,
    allowCancellation: w.allow_cancellation,
    status: w.status,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
  };
}

export function toReservation(w: WireReservation): Reservation {
  return {
    id: w.id,
    listingId: w.listing_id,
    recipientId: w.recipient_id,
    ...(w.recipient_name !== undefined ? { recipientName: w.recipient_name } : {}),
    quantity: w.quantity,
    status: w.status,
    createdAt: w.created_at,
    updatedAt: w.updated_at,
  };
}

/**
 * Body for POST /listings and PATCH /listings/{id}. Only the fields present in
 * the input are sent, so a PATCH stays partial (the API rejects a status change
 * mixed with other fields).
 *
 * imageUrl is not sent: the API stores S3 object keys (image_key), never full
 * URLs, and photo upload is not built yet (see docs/integration-notes.md).
 */
export function toWireListingBody(input: Partial<ListingInput> & { status?: ListingUpdate['status'] }) {
  const body: Record<string, unknown> = {};
  if (input.title !== undefined) body.title = input.title;
  if (input.description !== undefined) body.description = input.description;
  if (input.quantityOffered !== undefined) body.quantity_offered = input.quantityOffered;
  if (input.locationId !== undefined) body.location_id = input.locationId;
  if (input.pickupStart !== undefined) body.pickup_start = input.pickupStart;
  if (input.pickupEnd !== undefined) body.pickup_end = input.pickupEnd;
  if (input.allowCancellation !== undefined) body.allow_cancellation = input.allowCancellation;
  if (input.status !== undefined) body.status = input.status;
  return body;
}

/** One readable sentence for the user, including which fields were wrong. */
function errorMessage(err: { message?: string; details?: WireErrorDetail[] } | undefined, status: number): string {
  const base = err?.message ?? `Request failed (${status}).`;
  const details = Array.isArray(err?.details) ? err.details : [];
  if (details.length === 0) return base;
  const parts = details.map((d) => (d.field ? `${d.field}: ${d.message}` : d.message));
  return `${base} ${parts.join('; ')}`;
}

/** Path segment for an ID taken from the URL or data. */
const seg = (id: Id) => encodeURIComponent(String(id));

export function createHttpApi(baseUrl: string): Api {
  const root = baseUrl.replace(/\/+$/, '');

  /** Sends a request and returns the body's `data` (or undefined for 204). */
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = DEMO_TOKENS[getActingUser().id];
    let res: Response;
    try {
      res = await fetch(`${root}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          // Demo sign-in (PRD section 5): one public token per seeded account.
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
      throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', errorMessage(err, res.status));
    }
    return payload?.data as T;
  }

  return {
    listLocations: async () => {
      const rows = await request<{ id: Id; name: string; description: string | null }[]>('GET', '/locations');
      return rows.map((l): Location => ({ id: l.id, name: l.name, description: l.description ?? '' }));
    },

    listListings: async (filters: ListingFilters = {}) => {
      const q = new URLSearchParams();
      if (filters.locationId !== undefined) q.set('location_id', String(filters.locationId));
      if (filters.availableAt) {
        // "Window open at t": starts at or before t and ends at or after t.
        q.set('pickup_before', filters.availableAt);
        q.set('pickup_after', filters.availableAt);
      }
      q.set('limit', '100');
      const rows = await request<WireListing[]>('GET', `/listings?${q.toString()}`);
      return rows.map(toListing);
    },

    getListing: async (id) => toListing(await request<WireListing>('GET', `/listings/${seg(id)}`)),

    createListing: async (input: ListingInput) =>
      toListing(await request<WireListing>('POST', '/listings', toWireListingBody(input))),

    updateListing: async (id: Id, update: ListingUpdate) =>
      toListing(await request<WireListing>('PATCH', `/listings/${seg(id)}`, toWireListingBody(update))),

    createReservation: async (listingId, quantity): Promise<ReservationResult> => {
      const d = await request<{ reservation: WireReservation; listing: WireListing }>(
        'POST', `/listings/${seg(listingId)}/reservations`, { quantity });
      return { reservation: toReservation(d.reservation), listing: toListing(d.listing) };
    },

    cancelReservation: async (id) => {
      await request<unknown>('DELETE', `/reservations/${seg(id)}`);
    },

    recordHandoff: async (id: Id, status: HandoffStatus) =>
      toReservation(await request<WireReservation>('PATCH', `/reservations/${seg(id)}`, { status })),

    myReservations: async () => {
      const rows = await request<(WireReservation & { listing: WireListing })[]>('GET', '/me/reservations');
      return rows.map((r): ReservationWithListing => ({ ...toReservation(r), listing: toListing(r.listing) }));
    },

    providerListings: async () => {
      const rows = await request<(WireListing & { reservations: WireReservation[] })[]>('GET', '/provider/listings');
      return rows.map((l): ProviderListing => ({ ...toListing(l), reservations: l.reservations.map(toReservation) }));
    },

    impact: async (): Promise<ImpactTotals> => {
      const t = await request<WireImpact>('GET', '/admin/impact');
      return {
        portionsListed: t.portions_listed,
        portionsReserved: t.portions_reserved,
        portionsCollected: t.portions_collected,
        portionsNoShow: t.portions_no_show,
        portionsExpired: t.portions_expired,
        portionsAvailableNow: t.portions_available_now,
      };
    },
  };
}
