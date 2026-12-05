-- V003: least-privilege database login for the expiry Lambda.
-- On RDS the role authenticates with IAM database authentication (no password
-- stored anywhere); locally the role exists but is unused.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'expiry_lambda') THEN
        CREATE ROLE expiry_lambda LOGIN;
    END IF;
    -- rds_iam only exists on Amazon RDS.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
        GRANT rds_iam TO expiry_lambda;
    END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO expiry_lambda;
-- Read listings, and change only status (updated_at is set by trigger).
GRANT SELECT ON listings TO expiry_lambda;
GRANT UPDATE (status, updated_at) ON listings TO expiry_lambda;
-- Record each run.
GRANT SELECT, INSERT ON expiry_runs TO expiry_lambda;
