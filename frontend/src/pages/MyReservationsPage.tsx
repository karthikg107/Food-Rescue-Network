import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type ReservationWithListing } from '../api';
import { ConfirmAction } from '../components/ConfirmAction';
import { EmptyState, ErrorState, Loading, Notice } from '../components/States';
import { StatusBadge } from '../components/StatusBadge';
import { formatWindow, relativeToNow } from '../lib/time';
import { errorMessage, useAsync } from '../lib/useAsync';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useNow } from '../lib/useNow';

function isOpen(r: ReservationWithListing, now: number): boolean {
  return r.status === 'RESERVED' && Date.parse(r.listing.pickupEnd) > now;
}

export function MyReservationsPage() {
  const reservations = useAsync(() => api.myReservations(), []);
  const now = useNow();
  useDocumentTitle('My reservations');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  async function cancel(r: ReservationWithListing) {
    setBusyId(r.id);
    setNotice(null);
    try {
      await api.cancelReservation(r.id);
      setNotice({
        kind: 'success',
        text: `Cancelled your reservation for ${r.listing.title}. The ${r.quantity} portion${r.quantity === 1 ? ' is' : 's are'} available to others again.`,
      });
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusyId(null);
      reservations.reload();
    }
  }

  return (
    <section>
      <div className="page-head">
        <h1>My reservations</h1>
      </div>

      {notice && (
        <Notice kind={notice.kind} onDismiss={() => setNotice(null)} focusOnShow>
          {notice.text}
        </Notice>
      )}

      {reservations.loading && !reservations.data ? (
        <Loading label="Loading your reservations…" />
      ) : reservations.error ? (
        <ErrorState error={reservations.error} onRetry={reservations.reload} />
      ) : !reservations.data?.length ? (
        <EmptyState title="You haven't reserved anything yet">
          <p>
            <Link to="/">Browse available food</Link>
          </p>
        </EmptyState>
      ) : (
        <ul className="stack">
          {reservations.data.map((r) => (
            <li key={r.id} className="card card-body row-card">
              <div>
                <div className="card-top">
                  <h2>
                    <Link to={`/listings/${r.listingId}`}>{r.listing.title}</Link>
                  </h2>
                  <StatusBadge status={r.status} />
                </div>
                <p>
                  {r.quantity} portion{r.quantity === 1 ? '' : 's'} · {r.listing.locationName}
                </p>
                <p className="muted">
                  Pickup {formatWindow(r.listing.pickupStart, r.listing.pickupEnd)}
                  {r.status === 'RESERVED' && ` · deadline ${relativeToNow(r.listing.pickupEnd, now)}`}
                </p>
              </div>

              {isOpen(r, now) && !r.listing.allowCancellation && (
                <p className="muted small row-actions">This cafeteria doesn't allow cancellations for this listing.</p>
              )}
              {isOpen(r, now) && r.listing.allowCancellation && (
                <div className="row-actions">
                  <ConfirmAction
                    label="Cancel reservation"
                    context={`for ${r.listing.title}`}
                    question={`Cancel this reservation for ${r.listing.title}?`}
                    confirmLabel="Yes, cancel"
                    busyLabel="Cancelling…"
                    busy={busyId === r.id}
                    onConfirm={() => cancel(r)}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
