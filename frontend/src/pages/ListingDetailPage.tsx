import { useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, type Reservation } from '../api';
import { useUser } from '../auth/UserContext';
import { Field } from '../components/Field';
import { Portions } from '../components/Portions';
import { ErrorState, Loading, Notice } from '../components/States';
import { StatusBadge } from '../components/StatusBadge';
import { formatDateTime, formatWindow, relativeToNow } from '../lib/time';
import { errorMessage, useAsync } from '../lib/useAsync';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useNow } from '../lib/useNow';
import { validateReservationQuantity } from '../lib/validation';

const UNAVAILABLE_TEXT: Record<string, string> = {
  FULLY_RESERVED: 'Every portion has been reserved.',
  EXPIRED: 'The pickup deadline has passed.',
  CANCELLED: 'The cafeteria cancelled this listing.',
  COMPLETED: 'This listing has been closed by the cafeteria.',
};

export function ListingDetailPage() {
  const id = Number(useParams().id);
  const { user } = useUser();
  const listing = useAsync(() => api.getListing(id), [id]);
  const now = useNow();

  const [quantity, setQuantity] = useState('1');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState<Reservation | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const quantityRef = useRef<HTMLInputElement>(null);

  const notFound = listing.error instanceof ApiError && listing.error.status === 404;
  useDocumentTitle(listing.data?.title ?? (notFound ? 'Listing not found' : 'Listing'));

  if (listing.loading && !listing.data) return <Loading label="Loading listing…" />;
  if (listing.error) {
    if (notFound) {
      return (
        <section className="state">
          <h1 className="state-title">Listing not found</h1>
          <Link to="/">Back to available food</Link>
        </section>
      );
    }
    return <ErrorState error={listing.error} onRetry={listing.reload} />;
  }
  const l = listing.data!;

  const open = l.status === 'ACTIVE' && Date.parse(l.pickupEnd) > now;
  const canReserve = user.role === 'RECIPIENT' && open && l.quantityAvailable > 0;
  const isOwner = user.role === 'ADMIN' || l.providerId === user.id;

  async function reserve(e: FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    setConfirmed(null);
    const problem = validateReservationQuantity(quantity, l.quantityAvailable);
    setFieldError(problem);
    if (problem) {
      quantityRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const { reservation } = await api.createReservation(l.id, Number(quantity));
      setConfirmed(reservation);
      setQuantity('1');
    } catch (err) {
      setSubmitError(errorMessage(err));
    } finally {
      setSubmitting(false);
      // Always re-read: availability changed either way.
      listing.reload();
    }
  }

  return (
    <section className="detail">
      <Link to="/" className="back">
        <span aria-hidden="true">← </span>All available food
      </Link>

      <div className="detail-layout">
        <div className="card">
          {l.imageUrl && <img className="detail-img" src={l.imageUrl} alt={l.title} />}
          <div className="card-body">
            <div className="card-top">
              <h1>{l.title}</h1>
              <StatusBadge status={l.status} />
            </div>
            {l.providerName && <p className="muted">Offered by {l.providerName}</p>}
            {l.description && <p className="description">{l.description}</p>}

            <dl className="facts">
              <dt>Pickup location</dt>
              <dd>{l.locationName}</dd>
              <dt>Pickup window</dt>
              <dd>
                {formatWindow(l.pickupStart, l.pickupEnd)}
                <span className="muted"> (deadline {relativeToNow(l.pickupEnd, now)})</span>
              </dd>
              <dt>Cancelling</dt>
              <dd>{l.allowCancellation ? 'Allowed before the deadline' : 'Not allowed for this listing'}</dd>
              <dt>Last updated</dt>
              <dd>{formatDateTime(l.updatedAt)}</dd>
            </dl>
            <Portions available={l.quantityAvailable} offered={l.quantityOffered} />
          </div>
        </div>

        <aside className="card card-body reserve-panel">
          {confirmed && (
            <Notice kind="success" onDismiss={() => setConfirmed(null)} focusOnShow>
              <strong>
                Reserved {confirmed.quantity} portion{confirmed.quantity === 1 ? '' : 's'}.
              </strong>{' '}
              Pick up at {l.locationName} before {formatDateTime(l.pickupEnd)}.{' '}
              <Link to="/my-reservations">See my reservations</Link>
            </Notice>
          )}
          {submitError && (
            <Notice kind="error" onDismiss={() => setSubmitError(null)} focusOnShow>
              {submitError}
            </Notice>
          )}

          {canReserve ? (
            <form onSubmit={reserve} noValidate>
              <h2>Reserve portions</h2>
              <Field
                id="qty"
                label="How many portions?"
                hint={`${l.quantityAvailable} left`}
                error={fieldError ?? undefined}
              >
                {(control) => (
                  <input
                    {...control}
                    ref={quantityRef}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={l.quantityAvailable}
                    step={1}
                    value={quantity}
                    onChange={(e) => {
                      setQuantity(e.target.value);
                      setFieldError(null);
                    }}
                  />
                )}
              </Field>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Reserving…' : 'Reserve'}
              </button>
              {!l.allowCancellation && (
                <p className="small">
                  <strong>Reservations for this listing can't be cancelled.</strong>
                </p>
              )}
              <p className="muted small">Please only reserve what you'll collect, so others can have the rest.</p>
            </form>
          ) : !open || l.quantityAvailable === 0 ? (
            <div>
              <h2>Not available</h2>
              <p>{UNAVAILABLE_TEXT[l.status] ?? 'The pickup deadline has passed.'}</p>
            </div>
          ) : user.role !== 'RECIPIENT' ? (
            <div>
              <h2>Reservations</h2>
              <p className="muted">Switch to a recipient demo account to reserve portions.</p>
            </div>
          ) : null}

          {isOwner && user.role !== 'RECIPIENT' && (
            <p>
              <Link to={`/provider/listings/${l.id}/edit`}>Edit this listing</Link>
            </p>
          )}
        </aside>
      </div>
    </section>
  );
}
