-- Food Rescue Network: initial schema (PRD section 12).
-- PROVISIONAL: written with the backend so the API can run locally.
-- Krishna owns the schema; change it here through a new numbered migration,
-- and keep backend/src in step with any renamed columns.
-- All timestamps are TIMESTAMPTZ and stored in UTC.

CREATE TABLE users (
  id               BIGSERIAL PRIMARY KEY,
  display_name     TEXT        NOT NULL,
  demo_identifier  TEXT        NOT NULL UNIQUE,          -- e.g. "provider-north"; not a real email
  role             TEXT        NOT NULL CHECK (role IN ('PROVIDER', 'RECIPIENT', 'ADMIN')),
  -- SHA-256 hex of the demo bearer token. Only the hash is stored.
  -- Replace with Cognito subject IDs if Cognito is adopted.
  token_hash       TEXT        UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE locations (
  id           BIGSERIAL PRIMARY KEY,
  name         TEXT        NOT NULL,
  description  TEXT        NOT NULL DEFAULT '',
  active       BOOLEAN     NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE listings (
  id                  BIGSERIAL PRIMARY KEY,
  provider_id         BIGINT      NOT NULL REFERENCES users(id),
  location_id         BIGINT      NOT NULL REFERENCES locations(id),
  title               TEXT        NOT NULL,
  description         TEXT        NOT NULL DEFAULT '',
  quantity_offered    INTEGER     NOT NULL CHECK (quantity_offered > 0),
  quantity_available  INTEGER     NOT NULL CHECK (quantity_available >= 0),
  pickup_start        TIMESTAMPTZ NOT NULL,
  pickup_end          TIMESTAMPTZ NOT NULL,
  image_key           TEXT,                                -- S3 object key, optional
  status              TEXT        NOT NULL DEFAULT 'ACTIVE'
                      CHECK (status IN ('ACTIVE', 'FULLY_RESERVED', 'EXPIRED', 'CANCELLED', 'COMPLETED')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (quantity_available <= quantity_offered),
  CHECK (pickup_start < pickup_end)
);

-- Browse view and the expiry job both filter on status + deadline.
CREATE INDEX listings_status_deadline_idx ON listings (status, pickup_end);
CREATE INDEX listings_provider_idx        ON listings (provider_id);
CREATE INDEX listings_location_idx        ON listings (location_id);

CREATE TABLE reservations (
  id            BIGSERIAL PRIMARY KEY,
  listing_id    BIGINT      NOT NULL REFERENCES listings(id),
  recipient_id  BIGINT      NOT NULL REFERENCES users(id),
  quantity      INTEGER     NOT NULL CHECK (quantity > 0),
  status        TEXT        NOT NULL DEFAULT 'RESERVED'
                CHECK (status IN ('RESERVED', 'CANCELLED', 'COLLECTED', 'NO_SHOW')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX reservations_listing_idx   ON reservations (listing_id);
CREATE INDEX reservations_recipient_idx ON reservations (recipient_id);
