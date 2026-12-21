-- T-018 · control 0003: request context, entitlement helpers, RLS policies and grants for the
-- control plane. Same rules as T-005's 0003/0006 (moved, not changed), minus the patient tables.
--
-- Request context (D-012): withClinic() runs set_config('app.user_id', ..., true) and
-- set_config('app.clinic_id', ..., true) (= SET LOCAL). Missing/empty/malformed settings become
-- NULL and match nothing. app.clinic_id grants nothing without an ACTIVE membership.

-- ───────────── RLS installer (also used by later control migrations) ─────────────
-- ENABLE + FORCE RLS, revoke PUBLIC, and give the migration owner (whoever runs migrations) an
-- explicit policy, so seed/import/maintenance work on managed Postgres where the owner is not a
-- superuser and has no BYPASSRLS (T-018). The owner can alter its own tables anyway; app roles
-- can't use this policy (they can't SET ROLE to the owner).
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

-- The entitlement rule (source of truth; the patient DBs mirror its result, control 0004).
-- An unexpired override wins (on or off); otherwise the dock must be in the live plan.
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

-- Answers only for the caller's current clinic (or any clinic for a super admin).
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
ALTER FUNCTION app.is_super_admin() OWNER TO clinic_security;
ALTER FUNCTION app.dock_enabled(uuid, text) OWNER TO clinic_security;
ALTER FUNCTION app.has_dock(uuid, text) OWNER TO clinic_security;

REVOKE ALL ON FUNCTION app.setting_uuid(text), app.current_user_id(), app.current_clinic_id(),
  app.current_clinic_role(), app.is_super_admin(), app.has_dock(uuid, text),
  app.dock_enabled(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.setting_uuid(text), app.current_user_id(), app.current_clinic_id(),
  app.current_clinic_role(), app.is_super_admin(), app.has_dock(uuid, text) TO clinic_app, clinic_security;
GRANT EXECUTE ON FUNCTION app.setting_uuid(text), app.current_user_id() TO clinic_auth;

GRANT SELECT ON clinic_memberships, users, clinic_dock_overrides, clinic_subscriptions, plan_docks
  TO clinic_security;

-- ───────────── Enable + FORCE RLS everywhere ─────────────

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'sessions', 'accounts', 'verifications', 'clinics', 'clinic_memberships',
    'docks', 'dock_versions', 'plans', 'plan_docks', 'clinic_subscriptions',
    'clinic_dock_overrides', 'dock_requests', 'usage_meters', 'feature_flags'
  ] LOOP
    PERFORM app.force_rls(format('public.%I', t)::regclass);
  END LOOP;
END
$$;

CREATE POLICY security_read ON clinic_memberships FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON users FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON clinic_dock_overrides FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON clinic_subscriptions FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON plan_docks FOR SELECT TO clinic_security USING (true);

-- ───────────── Auth tables ─────────────

GRANT SELECT, DELETE ON users TO clinic_auth;
GRANT INSERT (id, email, email_verified, full_name, image, created_at, updated_at) ON users TO clinic_auth;
GRANT UPDATE (email, email_verified, full_name, image, updated_at) ON users TO clinic_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions, accounts, verifications TO clinic_auth;
CREATE POLICY auth_all ON users FOR ALL TO clinic_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON sessions FOR ALL TO clinic_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON accounts FOR ALL TO clinic_auth USING (true) WITH CHECK (true);
CREATE POLICY auth_all ON verifications FOR ALL TO clinic_auth USING (true) WITH CHECK (true);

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
-- clinic_app gets the contract columns only: the encrypted patient DB columns are read through
-- app.clinic_patient_route() and written through app.set_clinic_patient_db() (control 0004).

GRANT SELECT (id, name, slug, city, state, timezone, data_region, created_at) ON clinics TO clinic_app;
GRANT INSERT (id, name, slug, city, state, timezone, data_region, created_at) ON clinics TO clinic_app;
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

GRANT SELECT, INSERT, UPDATE, DELETE ON usage_meters TO clinic_app;
CREATE POLICY clinic_isolation ON usage_meters FOR ALL TO clinic_app
  USING (clinic_id = app.current_clinic_id()) WITH CHECK (clinic_id = app.current_clinic_id());
CREATE POLICY app_super_read ON usage_meters FOR SELECT TO clinic_app USING (app.is_super_admin());

GRANT SELECT, INSERT, UPDATE, DELETE ON feature_flags TO clinic_app;
CREATE POLICY app_read ON feature_flags FOR SELECT TO clinic_app USING (
  (clinic_id IS NULL AND app.current_user_id() IS NOT NULL)
  OR clinic_id = app.current_clinic_id()
  OR app.is_super_admin()
);
CREATE POLICY app_write ON feature_flags FOR ALL TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());
