import type { ListingStatus, ReservationStatus } from '../api/types';

const LABELS: Record<ListingStatus | ReservationStatus, string> = {
  ACTIVE: 'Available',
  FULLY_RESERVED: 'Fully reserved',
  EXPIRED: 'Expired',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
  RESERVED: 'Reserved',
  COLLECTED: 'Collected',
  NO_SHOW: 'No-show',
};

export function StatusBadge({ status }: { status: ListingStatus | ReservationStatus }) {
  return <span className={`badge badge-${status.toLowerCase()}`}>{LABELS[status]}</span>;
}
