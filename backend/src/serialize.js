'use strict';

/**
 * JSON shapes from docs/integration-notes.md section 3 (camelCase, UTC ISO-8601),
 * plus providerName/recipientName from docs/api-contract.md request 1.
 *
 * A listing whose pickupEnd has passed is reported as EXPIRED even before the
 * expiry Lambda has written EXPIRED to the row, so the detail page and the
 * provider dashboard never show a stale ACTIVE. (Browse already hides these
 * through v_active_listings, and the impact view counts stored statuses.)
 */
const EFFECTIVE_STATUS_SQL = `
  CASE WHEN l.status IN ('ACTIVE', 'FULLY_RESERVED') AND l.pickup_end <= now()
       THEN 'EXPIRED' ELSE l.status END`;

const LISTING_COLUMNS = `
  l.id, l.provider_id, p.display_name AS provider_name,
  l.location_id, loc.name AS location_name,
  l.title, l.description, l.quantity_offered, l.quantity_available,
  l.pickup_start, l.pickup_end, l.image_key, l.allow_cancellation,
  ${EFFECTIVE_STATUS_SQL} AS status,
  l.created_at, l.updated_at`;

const LISTING_FROM = `
  FROM listings l
  JOIN users p       ON p.id = l.provider_id
  JOIN locations loc ON loc.id = l.location_id`;

const iso = (d) => (d instanceof Date ? d.toISOString() : d);

/** The DB stores S3 keys, never full URLs; the API builds imageUrl from the key. */
function keyToUrl(imageBaseUrl, key) {
  if (!key || !imageBaseUrl) return null;
  return imageBaseUrl + key.split('/').map(encodeURIComponent).join('/');
}

/**
 * Turn an incoming imageUrl into an S3 key. Only links into the project's photo
 * bucket (IMAGE_BASE_URL) are accepted, so the DB never holds outside URLs.
 * Returns undefined when the link is not acceptable.
 */
function urlToKey(imageBaseUrl, url) {
  if (url === null) return null;
  if (!imageBaseUrl || !url.startsWith(imageBaseUrl)) return undefined;
  let key;
  try {
    key = url.slice(imageBaseUrl.length).split('?')[0].split('/').map(decodeURIComponent).join('/');
  } catch {
    return undefined;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_\-./ ]{0,511}$/.test(key) || key.includes('..')) return undefined;
  return key;
}

function listingToJson(row, config) {
  return {
    id: row.id,
    providerId: row.provider_id,
    providerName: row.provider_name,
    locationId: row.location_id,
    locationName: row.location_name,
    title: row.title,
    description: row.description ?? '',
    quantityOffered: row.quantity_offered,
    quantityAvailable: row.quantity_available,
    pickupStart: iso(row.pickup_start),
    pickupEnd: iso(row.pickup_end),
    imageUrl: keyToUrl(config.imageBaseUrl, row.image_key),
    allowCancellation: row.allow_cancellation,
    status: row.status,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function reservationToJson(row) {
  const out = {
    id: row.id,
    listingId: row.listing_id,
    recipientId: row.recipient_id,
    quantity: row.quantity,
    status: row.status,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
  if (row.recipient_name !== undefined) out.recipientName = row.recipient_name;
  return out;
}

module.exports = {
  EFFECTIVE_STATUS_SQL, LISTING_COLUMNS, LISTING_FROM,
  listingToJson, reservationToJson, urlToKey, iso,
};
