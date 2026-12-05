// Shared shapes for the Food Rescue Network API.
// These mirror PRD sections 7, 9 and 12. Agree any change with the backend
// owner and update docs/api-contract.md at the same time.

export type Role = 'PROVIDER' | 'RECIPIENT' | 'ADMIN';

export type ListingStatus =
  | 'ACTIVE'
  | 'FULLY_RESERVED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'COMPLETED';

export type ReservationStatus = 'RESERVED' | 'CANCELLED' | 'COLLECTED' | 'NO_SHOW';

export interface User {
  id: string;
  displayName: string;
  role: Role;
}

export interface Location {
  id: string;
  name: string;
  description: string;
}

/** All timestamps are ISO-8601 strings in UTC. */
export interface Listing {
  id: string;
  providerId: string;
  providerName: string;
  locationId: string;
  locationName: string;
  title: string;
  description: string;
  quantityOffered: number;
  quantityAvailable: number;
  pickupStart: string;
  pickupEnd: string;
  imageUrl: string | null;
  status: ListingStatus;
  createdAt: string;
  updatedAt: string;
}

export interface Reservation {
  id: string;
  listingId: string;
  recipientId: string;
  recipientName: string;
  quantity: number;
  status: ReservationStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ReservationWithListing extends Reservation {
  listing: Listing;
}

export interface ProviderListing extends Listing {
  reservations: Reservation[];
}

export interface ImpactTotals {
  portionsListed: number;
  portionsReserved: number;
  portionsCollected: number;
  portionsExpired: number;
}

export interface ListingFilters {
  locationId?: string;
  /** Only listings whose pickup window is open at this ISO time. */
  availableAt?: string;
}

export interface ListingInput {
  title: string;
  description: string;
  quantityOffered: number;
  locationId: string;
  pickupStart: string;
  pickupEnd: string;
  imageUrl: string | null;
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
  getListing(id: string): Promise<Listing>;
  createListing(input: ListingInput): Promise<Listing>;
  updateListing(id: string, update: ListingUpdate): Promise<Listing>;
  createReservation(listingId: string, quantity: number): Promise<Reservation>;
  cancelReservation(id: string): Promise<Reservation>;
  markCollected(id: string): Promise<Reservation>;
  myReservations(): Promise<ReservationWithListing[]>;
  providerListings(): Promise<ProviderListing[]>;
  impact(): Promise<ImpactTotals>;
}
