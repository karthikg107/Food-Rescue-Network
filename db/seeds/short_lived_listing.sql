-- Adds one listing whose pickup deadline is 3 minutes away, for demo step 4
-- (watch the scheduled expiry Lambda expire it). Safe to run repeatedly.
INSERT INTO listings (provider_id, location_id, title, description,
                      quantity_offered, quantity_available, pickup_start, pickup_end, status)
VALUES (2, 1, 'Demo: sandwich platter (expires in 3 min)',
        'Short-lived listing for the expiry demo.',
        5, 5, now() - interval '1 minute', now() + interval '3 minutes', 'ACTIVE')
RETURNING id, title, pickup_end;
