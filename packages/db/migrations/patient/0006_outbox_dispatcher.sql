-- T-006 · patient 0006: event_outbox dispatcher role, retry backoff, and the dispatcher's dock check.
--
-- clinic_outbox is the ONLY role the outbox dispatcher (packages/dock-sdk/server) connects as.
-- It is deliberately narrow:
--   * NOSUPERUSER, NOBYPASSRLS, member of no role (same guarantees as clinic_app, 0001).
--   * event_outbox only: SELECT of the delivery columns, UPDATE of the delivery-state columns.
--     No INSERT (publishing happens in the producer's own transaction as clinic_app), no DELETE,
--     no UPDATE of type/payload/clinic_id/idempotency_key.
--   * No other table at all: it can never read patients, encounters or prescriptions.
--   * One SECURITY DEFINER helper, app.outbox_has_dock(), to skip consumers whose dock is off.
-- Payloads are ids only (AGENTS A1.3), so reading across clinics exposes no PII.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinic_outbox') THEN
    CREATE ROLE clinic_outbox NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'clinic_outbox'
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'clinic_outbox must not be superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
    WHERE r.rolname = 'clinic_outbox'
  ) THEN
    RAISE EXCEPTION 'clinic_outbox must not be a member of any role';
  END IF;
END
$$;

GRANT USAGE ON SCHEMA app, public TO clinic_outbox;

-- Retry backoff: the dispatcher only picks rows whose next attempt is due.
ALTER TABLE event_outbox ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
DROP INDEX event_outbox_unpublished_idx;
CREATE INDEX event_outbox_due_idx ON event_outbox (next_attempt_at) WHERE published_at IS NULL;

GRANT SELECT (id, clinic_id, type, idempotency_key, payload, version, occurred_at,
              published_at, attempts, next_attempt_at)
  ON event_outbox TO clinic_outbox;
GRANT UPDATE (published_at, attempts, last_error, next_attempt_at) ON event_outbox TO clinic_outbox;

-- Reads span clinics by design (payloads are ids only). Only undelivered rows are updatable, so
-- a delivered row can't be "un-published" or re-queued. (The SELECT policy can't also say
-- "undelivered": Postgres checks the updated row against it, which would refuse marking it published.)
CREATE POLICY outbox_dispatch_read ON event_outbox FOR SELECT TO clinic_outbox
  USING (true);
CREATE POLICY outbox_dispatch_update ON event_outbox FOR UPDATE TO clinic_outbox
  USING (published_at IS NULL)
  WITH CHECK (true);

-- app.dock_enabled() and app.has_dock() are defined in patient 0003 (they read the mirrored
-- clinic_docks_cache since T-018).

-- The dispatcher's check: was the consumer dock on for the event's clinic? No "current clinic"
-- guard, because the dispatcher has no user or clinic context. Executable by clinic_outbox only.
CREATE FUNCTION app.outbox_has_dock(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$ SELECT app.dock_enabled(p_clinic_id, p_dock_id) $$;
ALTER FUNCTION app.outbox_has_dock(uuid, text) OWNER TO clinic_security;
GRANT EXECUTE ON FUNCTION app.dock_enabled(uuid, text) TO clinic_security;
REVOKE ALL ON FUNCTION app.outbox_has_dock(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.outbox_has_dock(uuid, text) TO clinic_outbox;
