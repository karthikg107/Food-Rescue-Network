'use strict';

/**
 * A listing whose deadline has passed counts as EXPIRED in every API response,
 * even before the scheduled expiry Lambda has written EXPIRED to the row.
 * That way the UI is never wrong between Lambda runs.
 */
const EFFECTIVE_STATUS_SQL = `
  CASE WHEN l.status IN ('ACTIVE', 'FULLY_RESERVED') AND l.pickup_end <= now()
       THEN 'EXPIRED' ELSE l.status END`;

const LISTING_COLUMNS = `
  l.id, l.provider_id, p.display_name AS provider_name,
  l.location_id, loc.name AS location_name, loc.description AS location_description,
  l.title, l.description, l.quantity_offered, l.quantity_available,
  l.pickup_start, l.pickup_end, l.image_key, l.allow_cancellation,
  ${EFFECTIVE_STATUS_SQL} AS status,
  l.created_at, l.updated_at`;

const LISTING_FROM = `
  FROM listings l
  JOIN users p     ON p.id = l.provider_id
  JOIN locations loc ON loc.id = l.location_id`;

function imageUrl(baseUrl, key) {
  if (!key || !baseUrl) return null;
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return base + key.split('/').map(encodeURIComponent).join('/');
}

const iso = (d) => (d instanceof Date ? d.toISOString() : d);

function listingToJson(row, config) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    quantity_offered: row.quantity_offered,
    quantity_available: row.quantity_available,
    quantity_reserved: row.quantity_offered - row.quantity_available,
    pickup_start: iso(row.pickup_start),
    pickup_end: iso(row.pickup_end),
    allow_cancellation: row.allow_cancellation,
    location: { id: row.location_id, name: row.location_name, description: row.location_description ?? '' },
    provider: { id: row.provider_id, name: row.provider_name },
    image_key: row.image_key,
    image_url: imageUrl(config.imageBaseUrl, row.image_key),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function reservationToJson(row) {
  const out = {
    id: row.id,
    listing_id: row.listing_id,
    recipient_id: row.recipient_id,
    quantity: row.quantity,
    status: row.status,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
  if (row.recipient_name !== undefined) out.recipient_name = row.recipient_name;
  return out;
}

module.exports = {
  EFFECTIVE_STATUS_SQL, LISTING_COLUMNS, LISTING_FROM,
  listingToJson, reservationToJson, iso,
};
