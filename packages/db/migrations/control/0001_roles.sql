-- T-018 · control 0001: roles and the app schema for the CONTROL PLANE database (D-024).
-- The control plane holds zero PHI: clinics, users, Better Auth, memberships, plans, docks,
-- entitlements, meters, flags. Patient data lives only in the patient DBs (migrations/patient).
--
-- Runs as the migration owner. It does NOT need to be a superuser: CREATEROLE + owning the
-- database is enough (Supabase `postgres`, Aiven `avnadmin`). Roles are cluster-wide and shared
-- with migrations/patient when both sets run on one server; creation is idempotent.
--
--   clinic_app       the API: clinic and platform data through RLS only. NOSUPERUSER,
--                    NOBYPASSRLS, not an owner, member of no role.
--   clinic_auth      Better Auth: users, sessions, accounts, verifications only.
--   clinic_security  NOLOGIN owner of the SECURITY DEFINER helpers, SELECT-only policies.
--   clinic_sync      the mirror sync worker (T-018): reads the per-clinic sync queue and the
--                    entitlement/membership snapshot of any clinic (ids and roles only, no PHI).

-- Spelled out one by one (not a loop): infra/backup/pg-restore-check.sh finds the roles to
-- pre-create by grepping the migrations for CREATE ROLE <name>.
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
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_sync') THEN
    CREATE ROLE clinic_sync NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;

  -- Fail closed if a role was pre-created with dangerous attributes.
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('clinic_app', 'clinic_auth', 'clinic_security', 'clinic_sync')
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'clinic_app/clinic_auth/clinic_security/clinic_sync must not be superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION';
  END IF;

  -- The login roles must not be members of any role (no SET ROLE escape).
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles r2 ON r2.oid = m.member
    WHERE r2.rolname IN ('clinic_app', 'clinic_auth', 'clinic_sync')
  ) THEN
    RAISE EXCEPTION 'clinic_app, clinic_auth and clinic_sync must not be members of any role';
  END IF;
END
$$;

-- The migration owner must be able to hand functions to clinic_security (needs SET on it).
DO $$
BEGIN
  IF NOT pg_has_role(current_user, 'clinic_security', 'SET') THEN
    EXECUTE format('GRANT clinic_security TO %I WITH SET TRUE', current_user);
  END IF;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA IF NOT EXISTS app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
-- ALTER FUNCTION ... OWNER TO clinic_security needs the new owner to have CREATE on the schema
-- (a superuser skips this check; a managed-Postgres owner doesn't). clinic_security is NOLOGIN
-- and no app role can SET ROLE to it, so this adds no path for the API.
GRANT CREATE ON SCHEMA app TO clinic_security;
GRANT USAGE ON SCHEMA app TO clinic_app, clinic_auth, clinic_security, clinic_sync;
GRANT USAGE ON SCHEMA public TO clinic_app, clinic_auth, clinic_security, clinic_sync;
