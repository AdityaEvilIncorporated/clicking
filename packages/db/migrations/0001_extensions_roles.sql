-- T-005 · 0001: extensions and database roles.
-- Runs as the migration owner (the role that owns every table). The app never connects as it.
--
-- Roles (cluster-wide, created once, NOLOGIN here; login + password are set per environment
-- from secrets, never in a migration):
--   clinic_app       the API's role for all clinic and platform data. Not superuser, not table
--                    owner, NOBYPASSRLS, member of no role, so it cannot SET ROLE or disable RLS.
--   clinic_auth      Better Auth's role: only the auth tables (users, sessions, accounts,
--                    verifications). It cannot read clinic data.
--   clinic_security  NOLOGIN owner of the SECURITY DEFINER helpers (membership and entitlement
--                    lookups). It has narrow SELECT-only policies, no BYPASSRLS.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_app') THEN
    CREATE ROLE clinic_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_auth') THEN
    CREATE ROLE clinic_auth NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_security') THEN
    CREATE ROLE clinic_security NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;

  -- Fail closed if a role was pre-created with dangerous attributes.
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('clinic_app', 'clinic_auth', 'clinic_security')
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'clinic_app/clinic_auth/clinic_security must not be superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION';
  END IF;

  -- The app roles must not be members of any role (no SET ROLE escape).
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
    WHERE r.rolname IN ('clinic_app', 'clinic_auth')
  ) THEN
    RAISE EXCEPTION 'clinic_app and clinic_auth must not be members of any role';
  END IF;
END
$$;

-- The migration owner must be able to hand functions to clinic_security.
DO $$
BEGIN
  IF NOT pg_has_role(current_user, 'clinic_security', 'MEMBER') THEN
    EXECUTE format('GRANT clinic_security TO %I', current_user);
  END IF;
END
$$;

-- Nobody but the owner creates objects in public (PG15+ default; restated for clarity).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA IF NOT EXISTS app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO clinic_app, clinic_auth, clinic_security;
GRANT USAGE ON SCHEMA public TO clinic_app, clinic_auth, clinic_security;
