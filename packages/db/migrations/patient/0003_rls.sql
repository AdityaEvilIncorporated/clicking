-- T-005/T-018 · patient 0003: request context, has_dock(), RLS policies, grants, append-only
-- triggers for a patient DB. Policies are T-005's, unchanged. What changed with the split (D-024):
-- the helpers read this DB's mirrors (clinic_members_cache, clinic_docks_cache, patient 0002)
-- instead of control-plane tables, keeping their names and signatures:
--   app.current_clinic_id()  app.clinic_id, only while app.user_id is an ACTIVE member (mirror).
--   app.has_dock(c, d)       the mirrored dock list (with expiry); caller's own clinic only.
--   app.is_super_admin()     always false here: platform admins get nothing in a patient DB.
--                            Global reference data (drug master, salts) is written by the
--                            migration owner / importer through the migration_owner policy.
-- Request context (D-012): withClinic() sets app.user_id / app.clinic_id with SET LOCAL.
-- Missing, empty or malformed settings become NULL and match nothing (deny, never error-open).

-- ───────────── RLS installer ─────────────
-- ENABLE + FORCE RLS, revoke PUBLIC, and an explicit policy for the migration owner so seed and
-- the drug importer work where the owner isn't a superuser and has no BYPASSRLS (T-018).
CREATE FUNCTION app.force_rls(p_table regclass) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', p_table);
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy WHERE polrelid = p_table AND polname = 'migration_owner'
  ) THEN
    EXECUTE format(
      'CREATE POLICY migration_owner ON %s FOR ALL TO %I USING (true) WITH CHECK (true)',
      p_table, current_user);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION app.force_rls(regclass) FROM PUBLIC;

-- ───────────── Context helpers ─────────────

CREATE FUNCTION app.setting_uuid(name text) RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN s ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN s::uuid
  END
  FROM (SELECT nullif(current_setting(name, true), '') AS s) AS x
$$;

CREATE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$ SELECT app.setting_uuid('app.user_id') $$;

CREATE FUNCTION app.current_clinic_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT m.clinic_id
  FROM public.clinic_members_cache m
  WHERE m.clinic_id = app.setting_uuid('app.clinic_id')
    AND m.user_id = app.current_user_id()
$$;

CREATE FUNCTION app.current_clinic_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT m.role
  FROM public.clinic_members_cache m
  WHERE m.clinic_id = app.setting_uuid('app.clinic_id')
    AND m.user_id = app.current_user_id()
$$;

CREATE FUNCTION app.is_super_admin() RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$ SELECT false $$;

-- The mirrored entitlement, with no caller guard (only the definer wrappers call it).
CREATE FUNCTION app.dock_enabled(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_clinic_id IS NULL OR p_dock_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1 FROM public.clinic_docks_cache d
       WHERE d.clinic_id = p_clinic_id
         AND d.dock_id = p_dock_id
         AND (d.expires_at IS NULL OR d.expires_at > now())
    )
  END
$$;

CREATE FUNCTION app.has_dock(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_clinic_id IS NULL OR p_dock_id IS NULL THEN false
    WHEN p_clinic_id IS DISTINCT FROM app.current_clinic_id() AND NOT app.is_super_admin() THEN false
    ELSE app.dock_enabled(p_clinic_id, p_dock_id)
  END
$$;

ALTER FUNCTION app.current_clinic_id() OWNER TO clinic_security;
ALTER FUNCTION app.current_clinic_role() OWNER TO clinic_security;
ALTER FUNCTION app.dock_enabled(uuid, text) OWNER TO clinic_security;
ALTER FUNCTION app.has_dock(uuid, text) OWNER TO clinic_security;

REVOKE ALL ON FUNCTION app.setting_uuid(text), app.current_user_id(), app.current_clinic_id(),
  app.current_clinic_role(), app.is_super_admin(), app.has_dock(uuid, text),
  app.dock_enabled(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.setting_uuid(text), app.current_user_id(), app.current_clinic_id(),
  app.current_clinic_role(), app.is_super_admin(), app.has_dock(uuid, text) TO clinic_app, clinic_security;

-- What clinic_security may read (and nothing else). Writes to the mirrors: patient 0007 only.
GRANT SELECT ON clinic_members_cache, clinic_docks_cache, clinic_mirror TO clinic_security;

-- ───────────── Enable + FORCE RLS everywhere ─────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'clinic_mirror', 'clinic_docks_cache', 'clinic_members_cache',
    'patients', 'consents', 'encounters', 'prescriptions',
    'drugs_master', 'alias_phonetics', 'event_outbox', 'audit_logs'
  ] LOOP
    PERFORM app.force_rls(format('public.%I', t)::regclass);
  END LOOP;
END
$$;

-- clinic_security: read-only on the mirrors. clinic_app has no grant on them at all.
CREATE POLICY security_read ON clinic_mirror FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON clinic_docks_cache FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON clinic_members_cache FOR SELECT TO clinic_security USING (true);

-- ───────────── Clinical tables: strict clinic isolation, no super admin access ─────────────

GRANT SELECT, INSERT, UPDATE, DELETE ON patients, encounters TO clinic_app;
-- Consents are append-only: withdrawal is a new row (ConsentSchema).
GRANT SELECT, INSERT ON consents TO clinic_app;
-- Prescriptions are never deleted; approved versions are frozen by trigger below.
GRANT SELECT, INSERT, UPDATE ON prescriptions TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON event_outbox TO clinic_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patients', 'consents', 'encounters', 'prescriptions', 'event_outbox'] LOOP
    EXECUTE format(
      'CREATE POLICY clinic_isolation ON public.%I FOR ALL TO clinic_app '
      'USING (clinic_id = app.current_clinic_id()) WITH CHECK (clinic_id = app.current_clinic_id())', t);
  END LOOP;
END
$$;

-- ───────────── Audit log: append-only ─────────────

GRANT SELECT, INSERT ON audit_logs TO clinic_app;
CREATE POLICY app_read ON audit_logs FOR SELECT TO clinic_app USING (
  clinic_id = app.current_clinic_id() OR (clinic_id IS NULL AND app.is_super_admin())
);
CREATE POLICY app_insert ON audit_logs FOR INSERT TO clinic_app WITH CHECK (
  actor_user_id = app.current_user_id()
  AND (clinic_id = app.current_clinic_id() OR (clinic_id IS NULL AND app.is_super_admin()))
);

CREATE FUNCTION app.reject_change() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
REVOKE ALL ON FUNCTION app.reject_change() FROM PUBLIC;

-- Applies to every role, the owner included (only a superuser dropping the trigger gets past it).
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.reject_change();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_change();
CREATE TRIGGER consents_append_only BEFORE UPDATE OR DELETE ON consents
  FOR EACH ROW EXECUTE FUNCTION app.reject_change();

-- Approved prescription versions are immutable; changes create version + 1.
CREATE FUNCTION app.freeze_approved_prescription() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'approved prescription versions are immutable; create version + 1'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
REVOKE ALL ON FUNCTION app.freeze_approved_prescription() FROM PUBLIC;
CREATE TRIGGER prescriptions_freeze_approved BEFORE UPDATE OR DELETE ON prescriptions
  FOR EACH ROW EXECUTE FUNCTION app.freeze_approved_prescription();

-- ───────────── Drug master ─────────────
-- Global rows (clinic_id NULL) are written by the importer as the migration owner
-- (migration_owner policy); is_super_admin() is false in a patient DB, so the super-admin
-- branches below are inert here and kept only so the policies read the same as T-005's.

GRANT SELECT, INSERT, UPDATE, DELETE ON drugs_master TO clinic_app;
CREATE POLICY app_read ON drugs_master FOR SELECT TO clinic_app USING (
  (clinic_id IS NULL AND app.current_user_id() IS NOT NULL) OR clinic_id = app.current_clinic_id()
);
CREATE POLICY app_write ON drugs_master FOR ALL TO clinic_app
  USING ((clinic_id IS NOT NULL AND clinic_id = app.current_clinic_id()) OR (clinic_id IS NULL AND app.is_super_admin()))
  WITH CHECK (
    (clinic_id IS NOT NULL AND clinic_id = app.current_clinic_id() AND source = 'custom')
    OR (clinic_id IS NULL AND app.is_super_admin())
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON alias_phonetics TO clinic_app;
CREATE POLICY app_read ON alias_phonetics FOR SELECT TO clinic_app USING (app.current_user_id() IS NOT NULL);
CREATE POLICY app_write ON alias_phonetics FOR ALL TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());

-- ───────────── Dock tables (dk_<dock>_*) ─────────────
-- Every dock migration calls this right after CREATE TABLE (T-006's generator emits it):
--   SELECT app.enable_dock_rls('public.dk_reception_queue_tokens', 'reception-queue');
-- It checks the name prefix and clinic_id column, forces RLS, and adds the single clinic_app policy
--   clinic_id = app.current_clinic_id() AND app.has_dock(clinic_id, '<dock>')
-- (plus the migration_owner policy every table has).
-- Only the migration owner can call it.

CREATE FUNCTION app.enable_dock_rls(p_table regclass, p_dock_id text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_name text;
  v_schema text;
  v_prefix text := 'dk_' || replace(p_dock_id, '-', '_') || '_';
BEGIN
  SELECT c.relname, n.nspname INTO v_name, v_schema
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.oid = p_table;

  IF p_dock_id !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'dock id % must be kebab-case', p_dock_id;
  END IF;
  IF v_schema <> 'public' OR left(v_name, length(v_prefix)) <> v_prefix OR length(v_name) = length(v_prefix) THEN
    RAISE EXCEPTION 'dock table % must be public.%<name>', v_name, v_prefix;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = p_table AND attname = 'clinic_id' AND attnotnull
       AND atttypid = 'uuid'::regtype AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'dock table % needs clinic_id uuid NOT NULL', v_name;
  END IF;

  -- ENABLE + FORCE RLS, revoke PUBLIC, migration_owner policy (for the dock's seed.sql).
  PERFORM app.force_rls(p_table);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO clinic_app', p_table);
  EXECUTE format(
    'CREATE POLICY dock_isolation ON %s FOR ALL TO clinic_app '
    'USING (clinic_id = app.current_clinic_id() AND app.has_dock(clinic_id, %L)) '
    'WITH CHECK (clinic_id = app.current_clinic_id() AND app.has_dock(clinic_id, %L))',
    p_table, p_dock_id, p_dock_id);
END
$$;
REVOKE ALL ON FUNCTION app.enable_dock_rls(regclass, text) FROM PUBLIC;
