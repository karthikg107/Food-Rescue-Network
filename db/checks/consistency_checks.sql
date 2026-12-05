-- Integrity checks for acceptance testing. Every query should return ZERO rows.

-- 1. Availability must equal offered minus non-cancelled reservations
--    (ignores CANCELLED listings, whose remaining portions are moot).
SELECT 'availability_mismatch' AS check_name, l.id AS listing_id,
       l.quantity_offered, l.quantity_available,
       COALESCE(SUM(r.quantity) FILTER (WHERE r.status <> 'CANCELLED'), 0) AS reserved
FROM listings l
LEFT JOIN reservations r ON r.listing_id = l.id
WHERE l.status <> 'CANCELLED'
GROUP BY l.id
HAVING l.quantity_available
       <> l.quantity_offered - COALESCE(SUM(r.quantity) FILTER (WHERE r.status <> 'CANCELLED'), 0);

-- 2. Nothing bookable may be past its deadline once the expiry job has run.
SELECT 'stale_active_listing' AS check_name, id AS listing_id, status, pickup_end
FROM listings
WHERE status IN ('ACTIVE', 'FULLY_RESERVED') AND pickup_end <= now();

-- 3. Status and quantity agree.
SELECT 'status_quantity_mismatch' AS check_name, id AS listing_id, status, quantity_available
FROM listings
WHERE (status = 'ACTIVE' AND quantity_available = 0)
   OR (status = 'FULLY_RESERVED' AND quantity_available <> 0);

-- 4. Providers only list at their own cafeteria.
SELECT 'provider_location_mismatch' AS check_name, l.id AS listing_id, u.id AS provider_id
FROM listings l JOIN users u ON u.id = l.provider_id
WHERE u.role <> 'ADMIN' AND (u.role <> 'PROVIDER' OR u.location_id <> l.location_id);

-- 5. Only recipients hold reservations.
SELECT 'non_recipient_reservation' AS check_name, r.id AS reservation_id, u.role
FROM reservations r JOIN users u ON u.id = r.recipient_id
WHERE u.role <> 'RECIPIENT';
