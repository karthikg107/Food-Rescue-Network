-- V004: demo sign-in for the backend API (PRD section 5, MVP auth).
-- Each seeded demo account gets a bearer token; only its SHA-256 hex digest is
-- stored here. The API hashes the incoming "Authorization: Bearer <token>" and
-- looks the user up by this column. If Cognito is adopted, replace this column
-- with the Cognito subject ID in a later migration.

ALTER TABLE users ADD COLUMN token_hash TEXT;

ALTER TABLE users ADD CONSTRAINT users_token_hash_key UNIQUE (token_hash);

ALTER TABLE users ADD CONSTRAINT token_hash_is_sha256_hex
    CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$');
