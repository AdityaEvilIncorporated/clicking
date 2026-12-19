#!/bin/bash
# Gives the app roles from packages/db (T-005: clinic_app for the API, clinic_auth for Better Auth)
# a login and the passwords from the server .env. Idempotent: creates the roles NOLOGIN with the
# same safe attributes as migration 0001 if they don't exist yet, then sets LOGIN + PASSWORD.
# Runs inside the postgres container: at initdb (empty volume), and from scripts/deploy.sh /
# restore-to-live.sh (password rotation, restored data). Passwords never go on a command line.
set -euo pipefail
: "${APP_DB_PASSWORD:?APP_DB_PASSWORD is not set}"
: "${AUTH_DB_PASSWORD:?AUTH_DB_PASSWORD is not set}"

psql -v ON_ERROR_STOP=1 -q --username "${POSTGRES_USER:-postgres}" --dbname "${POSTGRES_DB:-clinic_os}" <<'SQL'
\getenv app_pw APP_DB_PASSWORD
\getenv auth_pw AUTH_DB_PASSWORD
\getenv db POSTGRES_DB
SELECT format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION', r)
FROM unnest(ARRAY['clinic_app', 'clinic_auth']) AS r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec
SELECT format('ALTER ROLE clinic_app LOGIN PASSWORD %L', :'app_pw') \gexec
SELECT format('ALTER ROLE clinic_auth LOGIN PASSWORD %L', :'auth_pw') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO clinic_app, clinic_auth', :'db') \gexec
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('clinic_app', 'clinic_auth')
             AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
    RAISE EXCEPTION 'clinic_app/clinic_auth must not be superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION';
  END IF;
END
$$;
SQL
echo "sync-roles: clinic_app and clinic_auth can log in"
