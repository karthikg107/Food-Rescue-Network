import { api } from '../api';
import { ErrorState, Loading } from '../components/States';
import { useAsync } from '../lib/useAsync';
import { useDocumentTitle } from '../lib/useDocumentTitle';

// Definitions follow the v_impact_totals view in the database.
const TILES = [
  { key: 'portionsListed', label: 'Portions listed', help: 'Offered across all listings that were not cancelled.' },
  { key: 'portionsReserved', label: 'Portions reserved', help: 'Reserved and not cancelled, including no-shows.' },
  { key: 'portionsCollected', label: 'Portions collected', help: 'Handed over and marked collected by the cafeteria.' },
  { key: 'portionsNoShow', label: 'No-shows', help: 'Reserved but never picked up.' },
  { key: 'portionsExpired', label: 'Portions expired', help: 'Still unreserved when a listing passed its deadline.' },
  { key: 'portionsAvailableNow', label: 'Available now', help: 'Open for reservation right now.' },
] as const;

export function ImpactPage() {
  useDocumentTitle('Impact');
  const impact = useAsync(() => api.impact(), []);

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Impact</h1>
          <p className="muted">
            Demo/project totals from the records in this system. Counts are portions, not weight or emissions.
          </p>
        </div>
        <button type="button" className="btn" onClick={impact.reload}>
          Refresh
        </button>
      </div>

      {impact.loading && !impact.data ? (
        <Loading label="Calculating totals…" />
      ) : impact.error ? (
        <ErrorState error={impact.error} onRetry={impact.reload} />
      ) : impact.data ? (
        <>
          <div className="stats stats-3">
            {TILES.map((t) => (
              <div key={t.key} className={`stat stat-${t.key}`}>
                <span className="stat-value">{impact.data![t.key].toLocaleString()}</span>
                <span className="stat-label">{t.label}</span>
                <span className="stat-help">{t.help}</span>
              </div>
            ))}
          </div>
          {impact.data.portionsListed > 0 && (
            <p className="muted">
              {Math.round((impact.data.portionsCollected / impact.data.portionsListed) * 100)}% of listed portions have
              been collected so far.
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}
