-- T-018 · control 0004: patient DB routing and the mirror sync queue (D-024).
--
-- RLS in a patient DB stays SQL-only, so each patient DB keeps a per-clinic mirror of what the
-- control plane decides: the clinic's enabled docks (clinic_docks_cache) and its active members
-- (clinic_members_cache). This file is the control-plane half:
--
--   clinic_sync_state  one row per clinic: `version` goes up in the SAME transaction as any change
--                      to the clinic's memberships, overrides, subscription, its plan's docks or
--                      its patient DB (triggers below). It is the control plane's outbox for the
--                      mirrors, coalesced per clinic: rows with version > synced_version are due.
--   app.mirror_snapshot(clinic)   the mirror's content: enabled docks (with expiry), active
--                      members (user id + role), the version, and refresh_after (the next time
--                      a dock can switch on/off by the clock alone). Ids and roles only, no PHI.
--
-- Who reads what:
--   clinic_sync (sync worker, no user context): the queue + any clinic's snapshot.
--   clinic_app (API, per request): the snapshot of its CURRENT clinic only, and the encrypted
--     route of a clinic (ciphertext + version, useless without CLINIC_DB_ENCRYPTION_KEY).
-- The API signs each snapshot (HMAC-SHA256, key derived from CLINIC_DB_ENCRYPTION_KEY) and the
-- patient DB refuses unsigned or older snapshots (patient 0007), so SQL injection as clinic_app
-- can't write itself into another clinic's membership mirror.

CREATE TABLE clinic_sync_state (
  clinic_id         uuid PRIMARY KEY REFERENCES clinics (id),
  version           bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  synced_version    bigint NOT NULL DEFAULT 0 CHECK (synced_version >= 0),
  changed_at        timestamptz NOT NULL DEFAULT now(),
  synced_at         timestamptz,
  attempts          integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at   timestamptz NOT NULL DEFAULT now(),
  -- Error class/code only, never a message (no PII, no URLs).
  last_error        text,
  CHECK (synced_version <= version)
);
CREATE INDEX clinic_sync_state_due_idx ON clinic_sync_state (next_attempt_at)
  WHERE synced_version < version;

SELECT app.force_rls('public.clinic_sync_state');

-- ───────────── Version bumps (triggers run as clinic_security) ─────────────

CREATE FUNCTION app.bump_clinic_sync(p_clinic_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.clinic_sync_state
     SET version = version + 1, changed_at = now(), attempts = 0, next_attempt_at = now()
   WHERE clinic_id = p_clinic_id
$$;

CREATE FUNCTION app.trg_clinic_sync_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO public.clinic_sync_state (clinic_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;

-- For tables with a clinic_id column: bump the old and the new clinic.
CREATE FUNCTION app.trg_clinic_sync_bump() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM app.bump_clinic_sync(OLD.clinic_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.clinic_id IS DISTINCT FROM OLD.clinic_id) THEN
    PERFORM app.bump_clinic_sync(NEW.clinic_id);
  END IF;
  RETURN NULL;
END
$$;

-- clinics: its own id (patient DB moved).
CREATE FUNCTION app.trg_clinic_sync_self() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.bump_clinic_sync(NEW.id);
  RETURN NULL;
END
$$;

-- plan_docks: every clinic subscribed to the plan.
CREATE FUNCTION app.trg_clinic_sync_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.bump_clinic_sync(s.clinic_id)
     FROM (SELECT DISTINCT cs.clinic_id
             FROM public.clinic_subscriptions cs
            WHERE cs.plan_id IN (
              SELECT (CASE WHEN TG_OP = 'DELETE' THEN OLD.plan_id ELSE NEW.plan_id END)
              UNION SELECT (CASE WHEN TG_OP = 'INSERT' THEN NEW.plan_id ELSE OLD.plan_id END))) AS s;
  RETURN NULL;
END
$$;

ALTER FUNCTION app.bump_clinic_sync(uuid) OWNER TO clinic_security;
ALTER FUNCTION app.trg_clinic_sync_insert() OWNER TO clinic_security;
ALTER FUNCTION app.trg_clinic_sync_bump() OWNER TO clinic_security;
ALTER FUNCTION app.trg_clinic_sync_self() OWNER TO clinic_security;
ALTER FUNCTION app.trg_clinic_sync_plan() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.bump_clinic_sync(uuid), app.trg_clinic_sync_insert(),
  app.trg_clinic_sync_bump(), app.trg_clinic_sync_self(), app.trg_clinic_sync_plan() FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE ON clinic_sync_state TO clinic_security;
CREATE POLICY security_all ON clinic_sync_state FOR ALL TO clinic_security USING (true) WITH CHECK (true);

CREATE TRIGGER clinics_sync_insert AFTER INSERT ON clinics
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_insert();
CREATE TRIGGER clinics_sync_patient_db AFTER UPDATE OF patient_db_url_enc ON clinics
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_self();
CREATE TRIGGER clinic_memberships_sync AFTER INSERT OR UPDATE OR DELETE ON clinic_memberships
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_bump();
CREATE TRIGGER clinic_dock_overrides_sync AFTER INSERT OR UPDATE OR DELETE ON clinic_dock_overrides
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_bump();
CREATE TRIGGER clinic_subscriptions_sync AFTER INSERT OR UPDATE OR DELETE ON clinic_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_bump();
CREATE TRIGGER plan_docks_sync AFTER INSERT OR UPDATE OR DELETE ON plan_docks
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_plan();

-- ───────────── The snapshot ─────────────

-- Same rule as app.dock_enabled(), expanded to the list of enabled docks. Each dock carries the
-- time it stops (override expiry or subscription end) so the patient DB fails closed on the
-- clock even before the next sync; refresh_after is when a dock could switch ON by the clock
-- (a subscription starting, an "off" override expiring).
CREATE FUNCTION app.mirror_snapshot(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH live_sub AS (
    SELECT s.plan_id, s.ends_at
      FROM public.clinic_subscriptions s
     WHERE s.clinic_id = p_clinic_id
       AND s.status IN ('trialing', 'active')
       AND s.starts_at <= now()
       AND (s.ends_at IS NULL OR s.ends_at > now())
  ), ovr AS (
    SELECT o.dock_id, o.enabled, o.expires_at
      FROM public.clinic_dock_overrides o
     WHERE o.clinic_id = p_clinic_id
       AND (o.expires_at IS NULL OR o.expires_at > now())
  ), enabled AS (
    SELECT o.dock_id, o.expires_at FROM ovr o WHERE o.enabled
    UNION ALL
    SELECT pd.dock_id, ls.ends_at
      FROM live_sub ls JOIN public.plan_docks pd ON pd.plan_id = ls.plan_id
     WHERE NOT EXISTS (SELECT 1 FROM ovr o WHERE o.dock_id = pd.dock_id)
  )
  SELECT jsonb_build_object(
    'v', 1,
    'clinic_id', c.id,
    'version', st.version,
    'snapshot_at', now(),
    'refresh_after', (
      SELECT min(t) FROM (
        SELECT o.expires_at AS t FROM ovr o WHERE o.expires_at IS NOT NULL AND NOT o.enabled
        UNION ALL
        SELECT s.starts_at FROM public.clinic_subscriptions s
         WHERE s.clinic_id = p_clinic_id AND s.status IN ('trialing', 'active') AND s.starts_at > now()
      ) AS x),
    'docks', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('dock_id', e.dock_id, 'expires_at', e.expires_at)
                        ORDER BY e.dock_id)
         FROM enabled e), '[]'::jsonb),
    'members', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('user_id', m.user_id, 'role', m.role) ORDER BY m.user_id)
         FROM public.clinic_memberships m
        WHERE m.clinic_id = p_clinic_id AND m.active), '[]'::jsonb)
  )
  FROM public.clinics c JOIN public.clinic_sync_state st ON st.clinic_id = c.id
  WHERE c.id = p_clinic_id
$$;

-- The API's per-request refresh: only for the caller's current clinic (active member).
CREATE FUNCTION app.clinic_mirror_snapshot(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN p_clinic_id IS NOT NULL AND p_clinic_id = app.current_clinic_id()
              THEN app.mirror_snapshot(p_clinic_id) END
$$;

-- Where a clinic's patient data lives: the encrypted BYO URL (NULL = shared patient DB) and the
-- current mirror version. is_member: the caller is an active member (per-request access check).
CREATE FUNCTION app.clinic_patient_route(p_clinic_id uuid)
RETURNS TABLE (patient_db_url_enc text, sync_version bigint, is_member boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT c.patient_db_url_enc, st.version,
         coalesce(p_clinic_id = app.current_clinic_id(), false)
    FROM public.clinics c JOIN public.clinic_sync_state st ON st.clinic_id = c.id
   WHERE c.id = p_clinic_id
$$;

-- BYO onboarding stores the encrypted URL (super admin only; onboarding.ts checks the DB first).
CREATE FUNCTION app.set_clinic_patient_db(p_clinic_id uuid, p_url_enc text, p_region_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT app.is_super_admin() THEN
    RAISE EXCEPTION 'only a super admin can move a clinic''s patient DB'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.clinics
     SET patient_db_url_enc = p_url_enc,
         patient_db_region_note = CASE WHEN p_url_enc IS NULL THEN NULL ELSE p_region_note END,
         patient_db_verified_at = CASE WHEN p_url_enc IS NULL THEN NULL ELSE now() END
   WHERE id = p_clinic_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown clinic' USING ERRCODE = 'no_data_found';
  END IF;
END
$$;

ALTER FUNCTION app.mirror_snapshot(uuid) OWNER TO clinic_security;
ALTER FUNCTION app.clinic_mirror_snapshot(uuid) OWNER TO clinic_security;
ALTER FUNCTION app.clinic_patient_route(uuid) OWNER TO clinic_security;
ALTER FUNCTION app.set_clinic_patient_db(uuid, text, text) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.mirror_snapshot(uuid), app.clinic_mirror_snapshot(uuid),
  app.clinic_patient_route(uuid), app.set_clinic_patient_db(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mirror_snapshot(uuid) TO clinic_sync;
GRANT EXECUTE ON FUNCTION app.clinic_mirror_snapshot(uuid), app.set_clinic_patient_db(uuid, text, text)
  TO clinic_app;
GRANT EXECUTE ON FUNCTION app.clinic_patient_route(uuid) TO clinic_app, clinic_sync;
-- clinic_sync calls clinic_patient_route() without user context; current_clinic_id() is NULL then.
GRANT EXECUTE ON FUNCTION app.current_clinic_id(), app.setting_uuid(text), app.current_user_id()
  TO clinic_sync;

GRANT SELECT (id, patient_db_url_enc) ON clinics TO clinic_security;
GRANT UPDATE (patient_db_url_enc, patient_db_region_note, patient_db_verified_at) ON clinics TO clinic_security;
CREATE POLICY security_read ON clinics FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_route ON clinics FOR UPDATE TO clinic_security USING (true) WITH CHECK (true);

-- ───────────── The sync worker's queue ─────────────

GRANT SELECT ON clinic_sync_state TO clinic_sync;
GRANT UPDATE (synced_version, synced_at, attempts, next_attempt_at, last_error)
  ON clinic_sync_state TO clinic_sync;
CREATE POLICY sync_read ON clinic_sync_state FOR SELECT TO clinic_sync USING (true);
CREATE POLICY sync_mark ON clinic_sync_state FOR UPDATE TO clinic_sync USING (true) WITH CHECK (true);

-- Existing clinics (none in production yet) get their state row.
INSERT INTO clinic_sync_state (clinic_id) SELECT id FROM clinics ON CONFLICT DO NOTHING;
