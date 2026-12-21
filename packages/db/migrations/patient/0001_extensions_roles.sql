-- T-005/T-018 · patient 0001: extensions and roles for a PATIENT database (D-024): the shared
-- Mumbai patient DB or a clinic's own (BYO) Postgres. Runs as the migration owner, which does not
-- need to be a superuser (CREATEROLE + database owner; pg_trgm, fuzzystrmatch and pgcrypto are
-- trusted extensions). The app never connects as the owner.
--
-- Roles (cluster-wide, created once, NOLOGIN here; login + password are set per environment
-- from secrets, never in a migration):
--   clinic_app       the API's role for all clinic and platform data. Not superuser, not table
--                    owner, NOBYPASSRLS, member of no role, so it cannot SET ROLE or disable RLS.
--   clinic_security  NOLOGIN owner of the SECURITY DEFINER helpers (mirror lookups, signed mirror
--                    refresh). Narrow policies, no BYPASSRLS.
-- (Better Auth's clinic_auth lives in the control plane only. clinic_outbox: patient 0006.)

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;
-- HMAC check of signed mirror snapshots (patient 0007). On Supabase it already exists in schema
-- `extensions`; IF NOT EXISTS keeps it there.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_app') THEN
    CREATE ROLE clinic_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_security') THEN
    CREATE ROLE clinic_security NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;

  -- Fail closed if a role was pre-created with dangerous attributes.
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('clinic_app', 'clinic_security')
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'clinic_app/clinic_security must not be superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION';
  END IF;

  -- The app roles must not be members of any role (no SET ROLE escape).
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
    WHERE r.rolname = 'clinic_app'
  ) THEN
    RAISE EXCEPTION 'clinic_app must not be a member of any role';
  END IF;
END
$$;

-- The migration owner must be able to hand functions to clinic_security.
DO $$
BEGIN
  IF NOT pg_has_role(current_user, 'clinic_security', 'SET') THEN
    EXECUTE format('GRANT clinic_security TO %I WITH SET TRUE', current_user);
  END IF;
END
$$;

-- Nobody but the owner creates objects in public (PG15+ default; restated for clarity).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA IF NOT EXISTS app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
-- ALTER FUNCTION ... OWNER TO clinic_security needs the new owner to have CREATE on the schema
-- (a superuser skips this check; a managed-Postgres owner doesn't). clinic_security is NOLOGIN
-- and no app role can SET ROLE to it, so this adds no path for the API.
GRANT CREATE ON SCHEMA app TO clinic_security;
GRANT USAGE ON SCHEMA app TO clinic_app, clinic_security;
GRANT USAGE ON SCHEMA public TO clinic_app, clinic_security;
