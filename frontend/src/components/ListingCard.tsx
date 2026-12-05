import { Link } from 'react-router-dom';
import type { Listing } from '../api/types';
import { formatWindow, relativeToNow } from '../lib/time';
import { Portions } from './Portions';
import { StatusBadge } from './StatusBadge';

export function ListingCard({ listing }: { listing: Listing }) {
  return (
    <article className="card listing-card">
      {listing.imageUrl && <img className="card-img" src={listing.imageUrl} alt="" loading="lazy" />}
      <div className="card-body">
        <div className="card-top">
          <h2>
            <Link to={`/listings/${listing.id}`}>{listing.title}</Link>
          </h2>
          <StatusBadge status={listing.status} />
        </div>
        <p className="muted">
          {listing.locationName}
          {listing.providerName && listing.providerName !== listing.locationName && ` · ${listing.providerName}`}
        </p>
        <p>
          Pickup {formatWindow(listing.pickupStart, listing.pickupEnd)}
          <br />
          <span className="muted">Deadline {relativeToNow(listing.pickupEnd)}</span>
        </p>
        <Portions available={listing.quantityAvailable} offered={listing.quantityOffered} />
      </div>
    </article>
  );
}
