-- T-006 · 0005: event_outbox dispatcher role, retry backoff, and the dispatcher's dock check.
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

-- The entitlement rule itself, with no caller guard. Not executable by any login role: only the
-- SECURITY DEFINER wrappers below (owned by clinic_security) call it, so the rule lives in one place.
CREATE FUNCTION app.dock_enabled(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_clinic_id IS NULL OR p_dock_id IS NULL THEN false
    ELSE coalesce(
      (SELECT o.enabled
         FROM public.clinic_dock_overrides o
        WHERE o.clinic_id = p_clinic_id
          AND o.dock_id = p_dock_id
          AND (o.expires_at IS NULL OR o.expires_at > now())),
      EXISTS (
        SELECT 1
          FROM public.clinic_subscriptions s
          JOIN public.plan_docks pd ON pd.plan_id = s.plan_id
         WHERE s.clinic_id = p_clinic_id
           AND pd.dock_id = p_dock_id
           AND s.status IN ('trialing', 'active')
           AND s.starts_at <= now()
           AND (s.ends_at IS NULL OR s.ends_at > now())
      )
    )
  END
$$;
ALTER FUNCTION app.dock_enabled(uuid, text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.dock_enabled(uuid, text) FROM PUBLIC;

-- has_dock() keeps its signature, owner, grants and caller guard (0003); only the body now
-- delegates to dock_enabled().
CREATE OR REPLACE FUNCTION app.has_dock(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_clinic_id IS NULL OR p_dock_id IS NULL THEN false
    WHEN p_clinic_id IS DISTINCT FROM app.current_clinic_id() AND NOT app.is_super_admin() THEN false
    ELSE app.dock_enabled(p_clinic_id, p_dock_id)
  END
$$;

-- The dispatcher's check: was the consumer dock on for the event's clinic? No "current clinic"
-- guard, because the dispatcher has no user or clinic context. Executable by clinic_outbox only.
CREATE FUNCTION app.outbox_has_dock(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$ SELECT app.dock_enabled(p_clinic_id, p_dock_id) $$;
ALTER FUNCTION app.outbox_has_dock(uuid, text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.outbox_has_dock(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.outbox_has_dock(uuid, text) TO clinic_outbox;
