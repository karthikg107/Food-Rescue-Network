import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, type HandoffStatus, type ProviderListing, type Reservation } from '../api';
import { demoUserName } from '../auth/demoUsers';
import { useUser } from '../auth/UserContext';
import { ConfirmAction } from '../components/ConfirmAction';
import { Portions } from '../components/Portions';
import { EmptyState, ErrorState, Loading, Notice } from '../components/States';
import { StatusBadge } from '../components/StatusBadge';
import { formatWindow, relativeToNow } from '../lib/time';
import { errorMessage, useAsync } from '../lib/useAsync';
import { useDocumentTitle } from '../lib/useDocumentTitle';

type NoticeState = { kind: 'success' | 'error'; text: string } | null;

function isOpen(l: ProviderListing): boolean {
  return l.status === 'ACTIVE' || l.status === 'FULLY_RESERVED';
}

export function ProviderDashboardPage() {
  const { user } = useUser();
  const location = useLocation();
  const navigate = useNavigate();
  const listings = useAsync(() => api.providerListings(), [user.id]);
  const heading = user.role === 'ADMIN' ? 'All listings' : 'My listings';
  useDocumentTitle(heading);

  // A message handed over from the listing form after saving.
  const [notice, setNotice] = useState<NoticeState>(() => {
    const flash = (location.state as { flash?: string } | null)?.flash;
    return flash ? { kind: 'success', text: flash } : null;
  });
  const [busy, setBusy] = useState<string | null>(null);

  async function act(key: string, action: () => Promise<unknown>, success: string) {
    setBusy(key);
    setNotice(null);
    try {
      await action();
      setNotice({ kind: 'success', text: success });
    } catch (err) {
      setNotice({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
      listings.reload();
    }
  }

  const all = listings.data ?? [];
  const open = all.filter(isOpen);
  const past = all.filter((l) => !isOpen(l));
  const awaitingPickup = open
    .flatMap((l) => l.reservations)
    .filter((r) => r.status === 'RESERVED')
    .reduce((s, r) => s + r.quantity, 0);

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>{heading}</h1>
          <p className="muted">Track reservations and record handoffs as people collect their food.</p>
        </div>
        <Link to="/provider/listings/new" className="btn btn-primary">
          New listing
        </Link>
      </div>

      {notice && (
        <Notice
          focusOnShow
          kind={notice.kind}
          onDismiss={() => {
            setNotice(null);
            navigate(location.pathname, { replace: true, state: null });
          }}
        >
          {notice.text}
        </Notice>
      )}

      {listings.loading && !listings.data ? (
        <Loading label="Loading your listings…" />
      ) : listings.error ? (
        <ErrorState error={listings.error} onRetry={listings.reload} />
      ) : all.length === 0 ? (
        <EmptyState title="You haven't posted any food yet">
          <p>
            <Link to="/provider/listings/new">Create your first listing</Link>
          </p>
        </EmptyState>
      ) : (
        <>
          <div className="stats">
            <div className="stat">
              <span className="stat-value">{open.length}</span>
              <span className="stat-label">Open listings</span>
            </div>
            <div className="stat">
              <span className="stat-value">{awaitingPickup}</span>
              <span className="stat-label">Portions awaiting pickup</span>
            </div>
          </div>

          <h2>Open</h2>
          {open.length === 0 ? (
            <p className="muted">No open listings.</p>
          ) : (
            <ul className="stack">
              {open.map((l) => (
                <li key={l.id} className="card card-body">
                  <ListingHeader l={l} />
                  <ReservationTable
                    listingTitle={l.title}
                    reservations={l.reservations}
                    busy={busy}
                    onHandoff={(r, status) =>
                      act(
                        `r${r.id}`,
                        () => api.recordHandoff(r.id, status),
                        status === 'COLLECTED'
                          ? `Marked ${r.quantity} portion${r.quantity === 1 ? '' : 's'} collected by ${recipientLabel(r)}.`
                          : `Marked ${recipientLabel(r)} as a no-show.`,
                      )
                    }
                  />
                  <div className="row-actions">
                    <Link to={`/provider/listings/${l.id}/edit`} className="btn">
                      Edit<span className="sr-only"> {l.title}</span>
                    </Link>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy === `l${l.id}`}
                      onClick={() => act(`l${l.id}`, () => api.updateListing(l.id, { status: 'COMPLETED' }), `Closed “${l.title}” as completed.`)}
                    >
                      Mark completed<span className="sr-only"> {l.title}</span>
                    </button>
                    <ConfirmAction
                      label="Cancel listing"
                      context={l.title}
                      triggerClassName="btn btn-quiet"
                      question="Cancel listing and any open reservations?"
                      confirmLabel="Yes, cancel listing"
                      busyLabel="Cancelling…"
                      busy={busy === `l${l.id}`}
                      onConfirm={() => act(`l${l.id}`, () => api.updateListing(l.id, { status: 'CANCELLED' }), `Cancelled “${l.title}”.`)}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}

          <h2>Past</h2>
          {past.length === 0 ? (
            <p className="muted">Nothing here yet.</p>
          ) : (
            <ul className="stack">
              {past.map((l) => (
                <li key={l.id} className="card card-body">
                  <ListingHeader l={l} />
                  <ReservationTable listingTitle={l.title} reservations={l.reservations} busy={busy} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function ListingHeader({ l }: { l: ProviderListing }) {
  return (
    <>
      <div className="card-top">
        <h3>
          <Link to={`/listings/${l.id}`}>{l.title}</Link>
        </h3>
        <StatusBadge status={l.status} />
      </div>
      <p className="muted">
        {l.locationName} · {formatWindow(l.pickupStart, l.pickupEnd)}
        {isOpen(l) && ` · deadline ${relativeToNow(l.pickupEnd)}`}
      </p>
      <Portions available={l.quantityAvailable} offered={l.quantityOffered} />
    </>
  );
}

function recipientLabel(r: Reservation): string {
  return r.recipientName ?? demoUserName(r.recipientId);
}

function ReservationTable({
  listingTitle,
  reservations,
  busy,
  onHandoff,
}: {
  listingTitle: string;
  reservations: Reservation[];
  busy: string | null;
  onHandoff?: (r: Reservation, status: HandoffStatus) => void;
}) {
  if (reservations.length === 0) return <p className="muted small">No reservations yet.</p>;
  return (
    // Focusable so keyboard users can scroll it sideways on small screens
    // (axe: scrollable-region-focusable).
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="table-wrap" role="region" aria-label={`Reservations for ${listingTitle}`} tabIndex={0}>
      <table>
        <caption className="sr-only">Reservations for {listingTitle}</caption>
        <thead>
          <tr>
            <th scope="col">Recipient</th>
            <th scope="col">Portions</th>
            <th scope="col">Status</th>
            {onHandoff && <th scope="col"><span className="sr-only">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {reservations.map((r) => (
            <tr key={r.id}>
              <td>{recipientLabel(r)}</td>
              <td>{r.quantity}</td>
              <td>
                <StatusBadge status={r.status} />
              </td>
              {onHandoff && (
                <td>
                  {r.status === 'RESERVED' && (
                    <div className="cell-actions">
                      <button type="button" className="btn btn-small" disabled={busy === `r${r.id}`} onClick={() => onHandoff(r, 'COLLECTED')}>
                        Collected<span className="sr-only"> by {recipientLabel(r)}</span>
                      </button>
                      <button type="button" className="btn btn-small btn-quiet" disabled={busy === `r${r.id}`} onClick={() => onHandoff(r, 'NO_SHOW')}>
                        No-show<span className="sr-only">: {recipientLabel(r)}</span>
                      </button>
                    </div>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
