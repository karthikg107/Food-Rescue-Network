-- V002: read views shared by the API (GET /listings, GET /admin/impact).
-- Keeping these definitions in the database means the browse rule and the
-- impact formulas live in one place and the demo checklist can query them directly.

-- Default browse view: active, has portions left, deadline still in the future.
CREATE VIEW v_active_listings AS
SELECT l.id,
       l.provider_id,
       l.location_id,
       loc.name AS location_name,
       l.title,
       l.description,
       l.quantity_offered,
       l.quantity_available,
       l.pickup_start,
       l.pickup_end,
       l.image_key,
       l.allow_cancellation,
       l.status,
       l.created_at,
       l.updated_at
FROM listings l
JOIN locations loc ON loc.id = l.location_id
WHERE l.status = 'ACTIVE'
  AND l.quantity_available > 0
  AND l.pickup_end > now();

-- Impact totals (demo/project figures; portions only, no weight or carbon claims).
--   portions_listed    = offered on every listing that was not cancelled
--   portions_reserved  = reservations that were not cancelled (RESERVED, COLLECTED, NO_SHOW)
--   portions_collected = reservations marked COLLECTED
--   portions_no_show   = reservations marked NO_SHOW
--   portions_expired   = portions still unreserved when a listing EXPIRED
--   portions_available_now = what a recipient can reserve right now
CREATE VIEW v_impact_totals AS
SELECT
    (SELECT COALESCE(SUM(quantity_offered), 0) FROM listings WHERE status <> 'CANCELLED')::INT
        AS portions_listed,
    (SELECT COALESCE(SUM(quantity), 0) FROM reservations WHERE status IN ('RESERVED', 'COLLECTED', 'NO_SHOW'))::INT
        AS portions_reserved,
    (SELECT COALESCE(SUM(quantity), 0) FROM reservations WHERE status = 'COLLECTED')::INT
        AS portions_collected,
    (SELECT COALESCE(SUM(quantity), 0) FROM reservations WHERE status = 'NO_SHOW')::INT
        AS portions_no_show,
    (SELECT COALESCE(SUM(quantity_available), 0) FROM listings WHERE status = 'EXPIRED')::INT
        AS portions_expired,
    (SELECT COALESCE(SUM(quantity_available), 0) FROM v_active_listings)::INT
        AS portions_available_now,
    (SELECT COUNT(*) FROM listings)::INT AS listings_total,
    (SELECT COUNT(*) FROM listings WHERE status = 'ACTIVE')::INT AS listings_active,
    (SELECT COUNT(*) FROM listings WHERE status = 'FULLY_RESERVED')::INT AS listings_fully_reserved,
    (SELECT COUNT(*) FROM listings WHERE status = 'EXPIRED')::INT AS listings_expired,
    (SELECT COUNT(*) FROM listings WHERE status = 'CANCELLED')::INT AS listings_cancelled,
    (SELECT COUNT(*) FROM listings WHERE status = 'COMPLETED')::INT AS listings_completed;
