-- T-005 · 0003: request context, has_dock(), RLS policies, grants, append-only triggers.
--
-- Request context (D-012): the API opens a transaction and runs
--   SELECT set_config('app.user_id', $1, true), set_config('app.clinic_id', $2, true)
-- (that is SET LOCAL, safe behind PgBouncer transaction pooling) via withClinic() in packages/db.
-- Every helper reads settings with current_setting(name, true): a missing, empty or malformed
-- value becomes NULL, and NULL matches no row. So a forgotten setting denies; it never errors open.
--
-- app.clinic_id alone grants nothing: app.current_clinic_id() returns it only while app.user_id
-- has an ACTIVE membership in that clinic. Super admins get platform tables only, never another
-- clinic's patients, encounters or prescriptions.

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

-- SECURITY DEFINER helpers run as clinic_security, which has SELECT-only policies on the few
-- tables they read. This avoids policy recursion on clinic_memberships without BYPASSRLS.

CREATE FUNCTION app.current_clinic_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT m.clinic_id
  FROM public.clinic_memberships m
  WHERE m.clinic_id = app.setting_uuid('app.clinic_id')
    AND m.user_id = app.current_user_id()
    AND m.active
$$;

CREATE FUNCTION app.current_clinic_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT m.role
  FROM public.clinic_memberships m
  WHERE m.clinic_id = app.setting_uuid('app.clinic_id')
    AND m.user_id = app.current_user_id()
    AND m.active
$$;

CREATE FUNCTION app.is_super_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(
    (SELECT u.is_super_admin FROM public.users u WHERE u.id = app.current_user_id()),
    false
  )
$$;

-- has_dock(clinic, dock): an unexpired clinic_dock_overrides row wins (it can switch a dock on or
-- off); otherwise the dock must be in the plan of the clinic's live subscription.
-- Answers only for the caller's current clinic (or any clinic for a super admin), so it can't
-- be used to probe other clinics' entitlements.
CREATE FUNCTION app.has_dock(p_clinic_id uuid, p_dock_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN p_clinic_id IS NULL OR p_dock_id IS NULL THEN false
    WHEN p_clinic_id IS DISTINCT FROM app.current_clinic_id() AND NOT app.is_super_admin() THEN false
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

-- Owned by clinic_security (NOLOGIN, no BYPASSRLS); callable only by the app roles.
ALTER FUNCTION app.current_clinic_id() OWNER TO clinic_security;
ALTER FUNCTION app.current_clinic_role() OWNER TO clinic_security;
ALTER FUNCTION app.is_super_admin() OWNER TO clinic_security;
ALTER FUNCTION app.has_dock(uuid, text) OWNER TO clinic_security;

REVOKE ALL ON FUNCTION app.setting_uuid(text), app.current_user_id(), app.current_clinic_id(),
  app.current_clinic_role(), app.is_super_admin(), app.has_dock(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.setting_uuid(text), app.current_user_id(), app.current_clinic_id(),
  app.current_clinic_role(), app.is_super_admin(), app.has_dock(uuid, text) TO clinic_app, clinic_security;
GRANT EXECUTE ON FUNCTION app.setting_uuid(text), app.current_user_id() TO clinic_auth;

-- What clinic_security may read (and nothing else).
GRANT SELECT ON clinic_memberships, users, clinic_dock_overrides, clinic_subscriptions, plan_docks
  TO clinic_security;

-- ───────────── Enable + FORCE RLS everywhere ─────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'sessions', 'accounts', 'verifications',
    'clinics', 'clinic_memberships', 'patients', 'consents', 'encounters', 'prescriptions',
    'drugs_master', 'alias_phonetics', 'event_outbox', 'audit_logs',
    'docks', 'dock_versions', 'plans', 'plan_docks', 'clinic_subscriptions',
    'clinic_dock_overrides', 'dock_requests', 'usage_meters', 'feature_flags'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', t);
  END LOOP;
END
$$;

-- clinic_security: read-only, only the lookup tables.
CREATE POLICY security_read ON clinic_memberships FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON users FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON clinic_dock_overrides FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON clinic_subscriptions FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON plan_docks FOR SELECT TO clinic_security USING (true);

-- ───────────── Auth tables ─────────────
-- clinic_auth owns sign-in. It can't set is_super_admin (column grants) and can't see clinic data.

GRANT SELECT, DELETE ON users TO clinic_auth;
GRANT INSERT (id, email, email_verified, full_name, image, created_at, updated_at) ON users TO clinic_auth;
GRANT UPDATE (email, email_verified, full_name, image, updated_at) ON users TO clinic_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions, accounts, verifications TO clinic_auth;
CREATE POLICY auth_all ON users FOR ALL TO clinic_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON sessions FOR ALL TO clinic_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON accounts FOR ALL TO clinic_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON verifications FOR ALL TO clinic_auth USING (true) WITH CHECK (true);

-- clinic_app sees itself, people in its current clinic, and (super admin) everyone. No sessions,
-- accounts or verifications at all.
GRANT SELECT ON users TO clinic_app;
GRANT UPDATE (full_name, image, updated_at) ON users TO clinic_app;
CREATE POLICY app_read ON users FOR SELECT TO clinic_app USING (
  id = app.current_user_id()
  OR id IN (SELECT m.user_id FROM clinic_memberships m WHERE m.clinic_id = app.current_clinic_id())
  OR app.is_super_admin()
);
CREATE POLICY app_update_self ON users FOR UPDATE TO clinic_app
  USING (id = app.current_user_id()) WITH CHECK (id = app.current_user_id());

-- ───────────── Clinics and memberships ─────────────

GRANT SELECT, INSERT ON clinics TO clinic_app;
GRANT UPDATE (name, slug, city, state) ON clinics TO clinic_app;
CREATE POLICY app_read ON clinics FOR SELECT TO clinic_app USING (
  id = app.current_clinic_id()
  OR id IN (SELECT m.clinic_id FROM clinic_memberships m WHERE m.user_id = app.current_user_id() AND m.active)
  OR app.is_super_admin()
);
CREATE POLICY app_insert ON clinics FOR INSERT TO clinic_app WITH CHECK (app.is_super_admin());
CREATE POLICY app_update ON clinics FOR UPDATE TO clinic_app
  USING ((id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin())
  WITH CHECK ((id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON clinic_memberships TO clinic_app;
CREATE POLICY app_read ON clinic_memberships FOR SELECT TO clinic_app USING (
  clinic_id = app.current_clinic_id() OR user_id = app.current_user_id() OR app.is_super_admin()
);
CREATE POLICY app_manage ON clinic_memberships FOR ALL TO clinic_app
  USING ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin())
  WITH CHECK ((clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner') OR app.is_super_admin());

-- ───────────── Clinical tables: strict clinic isolation, no super admin access ─────────────

GRANT SELECT, INSERT, UPDATE, DELETE ON patients, encounters TO clinic_app;
-- Consents are append-only: withdrawal is a new row (ConsentSchema).
GRANT SELECT, INSERT ON consents TO clinic_app;
-- Prescriptions are never deleted; approved versions are frozen by trigger below.
GRANT SELECT, INSERT, UPDATE ON prescriptions TO clinic_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON event_outbox, usage_meters TO clinic_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patients', 'consents', 'encounters', 'prescriptions', 'event_outbox', 'usage_meters'] LOOP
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

-- ───────────── Platform catalogue: read by any signed-in user, written by super admin ─────────────

GRANT SELECT, INSERT, UPDATE, DELETE ON docks, dock_versions, plans, plan_docks TO clinic_app;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['docks', 'dock_versions', 'plans', 'plan_docks'] LOOP
    EXECUTE format(
      'CREATE POLICY app_read ON public.%I FOR SELECT TO clinic_app USING (app.current_user_id() IS NOT NULL)', t);
    EXECUTE format(
      'CREATE POLICY app_write ON public.%I FOR ALL TO clinic_app '
      'USING (app.is_super_admin()) WITH CHECK (app.is_super_admin())', t);
  END LOOP;
END
$$;

-- ───────────── Per-clinic entitlements: clinic reads its own, super admin writes ─────────────

GRANT SELECT, INSERT, UPDATE, DELETE ON clinic_subscriptions, clinic_dock_overrides TO clinic_app;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_subscriptions', 'clinic_dock_overrides'] LOOP
    EXECUTE format(
      'CREATE POLICY app_read ON public.%I FOR SELECT TO clinic_app '
      'USING (clinic_id = app.current_clinic_id() OR app.is_super_admin())', t);
    EXECUTE format(
      'CREATE POLICY app_write ON public.%I FOR ALL TO clinic_app '
      'USING (app.is_super_admin()) WITH CHECK (app.is_super_admin())', t);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON dock_requests TO clinic_app;
CREATE POLICY app_read ON dock_requests FOR SELECT TO clinic_app
  USING (clinic_id = app.current_clinic_id() OR app.is_super_admin());
CREATE POLICY app_request ON dock_requests FOR INSERT TO clinic_app WITH CHECK (
  clinic_id = app.current_clinic_id() AND requested_by = app.current_user_id() AND status = 'open'
);
CREATE POLICY app_resolve ON dock_requests FOR UPDATE TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());

-- Super admin can read usage for metering dashboards (clinic_isolation above covers the clinic).
CREATE POLICY app_super_read ON usage_meters FOR SELECT TO clinic_app USING (app.is_super_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON feature_flags TO clinic_app;
CREATE POLICY app_read ON feature_flags FOR SELECT TO clinic_app USING (
  (clinic_id IS NULL AND app.current_user_id() IS NOT NULL)
  OR clinic_id = app.current_clinic_id()
  OR app.is_super_admin()
);
CREATE POLICY app_write ON feature_flags FOR ALL TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());

-- ───────────── Dock tables (dk_<dock>_*) ─────────────
-- Every dock migration calls this right after CREATE TABLE (T-006's generator emits it):
--   SELECT app.enable_dock_rls('public.dk_reception_queue_tokens', 'reception-queue');
-- It checks the name prefix and clinic_id column, forces RLS, and adds the single policy:
--   clinic_id = app.current_clinic_id() AND app.has_dock(clinic_id, '<dock>').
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

  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', p_table);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', p_table);
  EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', p_table);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO clinic_app', p_table);
  EXECUTE format(
    'CREATE POLICY dock_isolation ON %s FOR ALL TO clinic_app '
    'USING (clinic_id = app.current_clinic_id() AND app.has_dock(clinic_id, %L)) '
    'WITH CHECK (clinic_id = app.current_clinic_id() AND app.has_dock(clinic_id, %L))',
    p_table, p_dock_id, p_dock_id);
END
$$;
REVOKE ALL ON FUNCTION app.enable_dock_rls(regclass, text) FROM PUBLIC;
