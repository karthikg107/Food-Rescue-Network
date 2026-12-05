import { useState } from 'react';
import { api } from '../api';
import { ListingCard } from '../components/ListingCard';
import { EmptyState, ErrorState, Loading } from '../components/States';
import { fromLocalInputValue } from '../lib/time';
import { useAsync } from '../lib/useAsync';
import { useDocumentTitle } from '../lib/useDocumentTitle';

export function BrowsePage() {
  useDocumentTitle('Available food');
  const [locationId, setLocationId] = useState('');
  const [availableAt, setAvailableAt] = useState('');

  const locations = useAsync(() => api.listLocations(), []);
  const listings = useAsync(
    () =>
      api.listListings({
        locationId: locationId ? Number(locationId) : undefined,
        availableAt: fromLocalInputValue(availableAt) ?? undefined,
      }),
    [locationId, availableAt],
  );

  const filtered = Boolean(locationId || availableAt);

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Available food</h1>
          <p className="muted">Surplus food from campus cafeterias. Reserve portions before the pickup deadline.</p>
        </div>
        <button type="button" className="btn" onClick={listings.reload}>
          Refresh
        </button>
      </div>

      <form className="filters" onSubmit={(e) => e.preventDefault()}>
        <label>
          Location
          <select value={locationId} onChange={(e) => setLocationId(e.target.value)} disabled={!locations.data}>
            <option value="">All locations</option>
            {locations.data?.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Pickup open at
          <input type="datetime-local" value={availableAt} onChange={(e) => setAvailableAt(e.target.value)} />
        </label>
        {filtered && (
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              setLocationId('');
              setAvailableAt('');
            }}
          >
            Clear filters
          </button>
        )}
      </form>

      {listings.loading ? (
        <Loading label="Loading listings…" />
      ) : listings.error ? (
        <ErrorState error={listings.error} onRetry={listings.reload} />
      ) : listings.data && listings.data.length > 0 ? (
        <div className="grid">
          {listings.data.map((l) => (
            <ListingCard key={l.id} listing={l} />
          ))}
        </div>
      ) : (
        <EmptyState title={filtered ? 'No food matches these filters' : 'No food available right now'}>
          <p>{filtered ? 'Try another location or time.' : 'Check back later. New listings appear here as cafeterias post them.'}</p>
        </EmptyState>
      )}
    </section>
  );
}
