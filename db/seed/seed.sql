-- Fictional demo data. PROVISIONAL: Krishna owns the shared demo scenario.
-- Safe to re-run: clears existing rows first. NEVER run against a database with real data.
--
-- Demo bearer tokens (send as "Authorization: Bearer <token>"):
--   demo-admin-token        Demo Operator (ADMIN)
--   demo-provider-north     North Hall Cafeteria (PROVIDER)
--   demo-provider-south     South Commons Dining (PROVIDER)
--   demo-recipient-alex     Alex (RECIPIENT)
--   demo-recipient-sam      Sam (RECIPIENT)
-- The table stores only SHA-256 hashes. These tokens are for a demo only:
-- anyone who reads this file can use them.

BEGIN;

TRUNCATE reservations, listings, locations, users RESTART IDENTITY CASCADE;

INSERT INTO users (display_name, demo_identifier, role, token_hash) VALUES
  ('Demo Operator',        'admin',          'ADMIN',     encode(sha256('demo-admin-token'::bytea), 'hex')),
  ('North Hall Cafeteria', 'provider-north', 'PROVIDER',  encode(sha256('demo-provider-north'::bytea), 'hex')),
  ('South Commons Dining', 'provider-south', 'PROVIDER',  encode(sha256('demo-provider-south'::bytea), 'hex')),
  ('Alex',                 'recipient-alex', 'RECIPIENT', encode(sha256('demo-recipient-alex'::bytea), 'hex')),
  ('Sam',                  'recipient-sam',  'RECIPIENT', encode(sha256('demo-recipient-sam'::bytea), 'hex'));

INSERT INTO locations (name, description) VALUES
  ('North Hall',    'Ground floor pickup counter, north entrance'),
  ('South Commons', 'Side door by the loading area'),
  ('Library Cafe',  'Front counter');

-- Times are relative to now() so the demo always has live listings.
INSERT INTO listings (provider_id, location_id, title, description, quantity_offered, quantity_available,
                      pickup_start, pickup_end, status) VALUES
  (2, 1, 'Vegetable pasta trays', 'Penne with roasted vegetables. Bring a container.', 20, 18,
     now() - interval '30 minutes', now() + interval '3 hours', 'ACTIVE'),
  (2, 1, 'Bagels and muffins',    'Assorted bakery items from breakfast service.',      12, 12,
     now(), now() + interval '90 minutes', 'ACTIVE'),
  (3, 2, 'Rice and curry bowls',  'Chickpea curry with rice.',                          15, 0,
     now() - interval '1 hour', now() + interval '2 hours', 'FULLY_RESERVED'),
  (3, 2, 'Salad boxes',           'Short-lived demo listing for the expiry walkthrough.', 8, 8,
     now() - interval '20 minutes', now() + interval '6 minutes', 'ACTIVE'),
  (2, 3, 'Sandwich platters',     'Yesterday''s lunch service.',                         10, 4,
     now() - interval '26 hours', now() - interval '22 hours', 'EXPIRED');

INSERT INTO reservations (listing_id, recipient_id, quantity, status) VALUES
  (1, 4, 2,  'RESERVED'),
  (3, 4, 5,  'RESERVED'),
  (3, 5, 10, 'RESERVED'),
  (5, 4, 4,  'COLLECTED'),
  (5, 5, 2,  'NO_SHOW');

COMMIT;
