-- Demo seed data. ALL names, places and accounts are fictional.
-- DESTRUCTIVE: wipes every table and reloads. Only run against the project's
-- demo database. Times are relative to now() so the seed is always "fresh".
--
-- Expected totals right after seeding (see docs/demo-checklist.md):
--   portions_listed 72, reserved 27, collected 12, no_show 2, expired 11,
--   available_now 25. After the first expiry run, listing 7 expires: expired 20.

BEGIN;

TRUNCATE expiry_runs, reservations, listings, users, locations RESTART IDENTITY CASCADE;

INSERT INTO locations (id, name, description) VALUES
    (1, 'North Hall Dining',          'Fictional demo cafeteria, ground floor side entrance'),
    (2, 'Riverside Cafe',             'Fictional demo cafe, pickup counter by the windows'),
    (3, 'Engineering Commons Kiosk',  'Fictional demo kiosk, no provider assigned yet');

-- Demo bearer tokens (send "Authorization: Bearer <token>" to the API). Only the
-- SHA-256 hash is stored. They are public demo credentials: anyone who reads this
-- file can use them, so never reuse them outside the demo environment.
INSERT INTO users (id, display_name, demo_identifier, role, location_id, token_hash) VALUES
    (1, 'Demo Admin',             'admin@example.org',            'ADMIN',     NULL, encode(sha256('demo-admin'::bytea), 'hex')),
    (2, 'North Hall Kitchen',     'north.kitchen@example.org',    'PROVIDER',  1,    encode(sha256('demo-north-kitchen'::bytea), 'hex')),
    (3, 'Riverside Cafe Staff',   'riverside.staff@example.org',  'PROVIDER',  2,    encode(sha256('demo-riverside-staff'::bytea), 'hex')),
    (4, 'Alex (demo student)',    'alex@example.org',             'RECIPIENT', NULL, encode(sha256('demo-alex'::bytea), 'hex')),
    (5, 'Sam (demo student)',     'sam@example.org',              'RECIPIENT', NULL, encode(sha256('demo-sam'::bytea), 'hex')),
    (6, 'Campus Pantry (demo)',   'pantry@example.org',           'RECIPIENT', NULL, encode(sha256('demo-pantry'::bytea), 'hex'));

-- quantity_available always equals quantity_offered minus non-cancelled reservations.
INSERT INTO listings (id, provider_id, location_id, title, description,
                      quantity_offered, quantity_available, pickup_start, pickup_end,
                      allow_cancellation, status, created_at) VALUES
    -- 1: the main demo listing (reserve 2, then try to over-reserve)
    (1, 2, 1, 'Veggie wraps', 'Assorted vegetable wraps from the lunch line.',
        20, 17, now() - interval '30 minutes', now() + interval '3 hours',
        TRUE, 'ACTIVE', now() - interval '45 minutes'),
    (2, 3, 2, 'Lentil soup (16 oz cups)', 'Lidded cups, bring a bag.',
        12, 8, now() + interval '1 hour', now() + interval '5 hours',
        TRUE, 'ACTIVE', now() - interval '20 minutes'),
    (3, 2, 1, 'Fruit cups', 'Mixed fruit cups.',
        6, 0, now(), now() + interval '2 hours',
        FALSE, 'FULLY_RESERVED', now() - interval '1 hour'),
    (4, 3, 2, 'Pasta trays', 'Half-size trays from yesterday''s event.',
        10, 0, now() - interval '1 day 2 hours', now() - interval '1 day',
        TRUE, 'COMPLETED', now() - interval '1 day 3 hours'),
    (5, 2, 1, 'Bagels', 'Plain and sesame.',
        15, 11, now() - interval '2 days 3 hours', now() - interval '2 days',
        TRUE, 'EXPIRED', now() - interval '2 days 4 hours'),
    (6, 2, 1, 'Salad bowls', 'Cancelled by provider (demo).',
        8, 8, now() + interval '2 hours', now() + interval '4 hours',
        TRUE, 'CANCELLED', now() - interval '10 minutes'),
    -- 7: deadline already passed but still ACTIVE: the first expiry run must expire it
    (7, 3, 2, 'Blueberry muffins', 'Past deadline, waiting for the expiry job.',
        9, 9, now() - interval '2 hours', now() - interval '10 minutes',
        TRUE, 'ACTIVE', now() - interval '3 hours');

INSERT INTO reservations (id, listing_id, recipient_id, quantity, status, created_at) VALUES
    (1, 1, 4, 3, 'RESERVED',  now() - interval '25 minutes'),
    (2, 1, 5, 2, 'CANCELLED', now() - interval '20 minutes'),
    (3, 2, 6, 4, 'RESERVED',  now() - interval '15 minutes'),
    (4, 3, 4, 2, 'RESERVED',  now() - interval '50 minutes'),
    (5, 3, 6, 4, 'RESERVED',  now() - interval '40 minutes'),
    (6, 4, 5, 5, 'COLLECTED', now() - interval '1 day 2 hours'),
    (7, 4, 4, 3, 'COLLECTED', now() - interval '1 day 2 hours'),
    (8, 4, 6, 2, 'NO_SHOW',   now() - interval '1 day 2 hours'),
    (9, 5, 5, 4, 'COLLECTED', now() - interval '2 days 2 hours');

-- Explicit IDs were used above; move the identity counters past them.
SELECT setval(pg_get_serial_sequence('locations', 'id'),    (SELECT MAX(id) FROM locations));
SELECT setval(pg_get_serial_sequence('users', 'id'),        (SELECT MAX(id) FROM users));
SELECT setval(pg_get_serial_sequence('listings', 'id'),     (SELECT MAX(id) FROM listings));
SELECT setval(pg_get_serial_sequence('reservations', 'id'), (SELECT MAX(id) FROM reservations));

COMMIT;
