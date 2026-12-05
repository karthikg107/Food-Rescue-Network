// Shared shapes for the Food Rescue Network API.
// These follow docs/api-contract.md, which builds on the database contract in
// Krishna's docs/integration-notes.md. Agree any change with the backend owner
// and update the contract at the same time.

export type Role = 'PROVIDER' | 'RECIPIENT' | 'ADMIN';

export type ListingStatus =
  | 'ACTIVE'
  | 'FULLY_RESERVED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'COMPLETED';

export type ReservationStatus = 'RESERVED' | 'CANCELLED' | 'COLLECTED' | 'NO_SHOW';

/** Database IDs are BIGINT identities, sent as JSON numbers. */
export type Id = number;

export interface User {
  id: Id;
  displayName: string;
  role: Role;
  /** The cafeteria a provider manages; null for recipients and admins. */
  locationId: Id | null;
}

export interface Location {
  id: Id;
  name: string;
  description: string;
}

/** All timestamps are ISO-8601 strings in UTC. */
export interface Listing {
  id: Id;
  providerId: Id;
  /** Requested from the API; the UI copes if it is missing. */
  providerName?: string;
  locationId: Id;
  locationName: string;
  title: string;
  description: string;
  quantityOffered: number;
  quantityAvailable: number;
  pickupStart: string;
  pickupEnd: string;
  imageUrl: string | null;
  /** Whether recipients may cancel before the deadline. */
  allowCancellation: boolean;
  status: ListingStatus;
  createdAt: string;
  updatedAt: string;
}

export interface Reservation {
  id: Id;
  listingId: Id;
  recipientId: Id;
  /** Requested from the API; the UI copes if it is missing. */
  recipientName?: string;
  quantity: number;
  status: ReservationStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ReservationWithListing extends Reservation {
  listing: Listing;
}

/** POST /listings/{id}/reservations returns both, so the page updates in one trip. */
export interface ReservationResult {
  reservation: Reservation;
  listing: Listing;
}

export type HandoffStatus = Extract<ReservationStatus, 'COLLECTED' | 'NO_SHOW'>;

export interface ProviderListing extends Listing {
  reservations: Reservation[];
}

/** Mirrors the v_impact_totals view. */
export interface ImpactTotals {
  portionsListed: number;
  portionsReserved: number;
  portionsCollected: number;
  portionsNoShow: number;
  portionsExpired: number;
  portionsAvailableNow: number;
}

export interface ListingFilters {
  locationId?: Id;
  /** Only listings whose pickup window is open at this ISO time. */
  availableAt?: string;
}

export interface ListingInput {
  title: string;
  description: string;
  quantityOffered: number;
  locationId: Id;
  pickupStart: string;
  pickupEnd: string;
  imageUrl: string | null;
  allowCancellation: boolean;
}

export type ListingUpdate = Partial<ListingInput> & {
  status?: Extract<ListingStatus, 'CANCELLED' | 'COMPLETED'>;
};

/** Error body the API returns: { "error": { "code", "message" } }. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface Api {
  listLocations(): Promise<Location[]>;
  listListings(filters?: ListingFilters): Promise<Listing[]>;
  getListing(id: Id): Promise<Listing>;
  createListing(input: ListingInput): Promise<Listing>;
  updateListing(id: Id, update: ListingUpdate): Promise<Listing>;
  createReservation(listingId: Id, quantity: number): Promise<ReservationResult>;
  cancelReservation(id: Id): Promise<void>;
  recordHandoff(id: Id, status: HandoffStatus): Promise<Reservation>;
  myReservations(): Promise<ReservationWithListing[]>;
  providerListings(): Promise<ProviderListing[]>;
  impact(): Promise<ImpactTotals>;
}
