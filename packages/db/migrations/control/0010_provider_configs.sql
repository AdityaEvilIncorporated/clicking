-- T-028 · control 0010: no-code provider configs + system data mode (D-031).
--
-- Placement: control plane (zero PHI; never stores patient data).
-- Security:
--   - provider_configs & system_settings & platform_audit_events have FORCE RLS for super admin only.
--   - Secret fields are AES-256-GCM encrypted in `secret_enc` with a key HKDF-derived from
--     `CLINIC_DB_ENCRYPTION_KEY` (context `integrations`) and AAD bound to (kind, provider_id).
--   - Only non-secret hints (`…1234`) live in `secret_hints` so GET APIs never return or decrypt secrets.
--   - Runtime factories in the API resolve active providers via `app.runtime_integrations_snapshot()`
--     (SECURITY DEFINER owned by `clinic_security`), returning encrypted `secret_enc` for in-memory
--     decryption inside the Worker/API only.

CREATE TABLE provider_configs (
  kind          text PRIMARY KEY CHECK (kind IN ('ai', 'storage', 'realtime', 'whatsapp', 'email')),
  provider_id   text NOT NULL CHECK (provider_id ~ '^[a-z0-9._-]{2,64}$'),
  enabled       boolean NOT NULL DEFAULT true,
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_enc    text,
  secret_hints  jsonb NOT NULL DEFAULT '{}'::jsonb,
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by    uuid REFERENCES users (id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE system_settings (
  id                      integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data_mode               text NOT NULL DEFAULT 'synthetic' CHECK (data_mode IN ('synthetic', 'real')),
  real_mode_confirmed_at  timestamptz,
  real_mode_confirmed_by  uuid REFERENCES users (id),
  version                 integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by              uuid REFERENCES users (id),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

INSERT INTO system_settings (id, data_mode) VALUES (1, 'synthetic') ON CONFLICT DO NOTHING;

CREATE TABLE platform_audit_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id  uuid REFERENCES users (id),
  action         text NOT NULL CHECK (action ~ '^[a-z0-9._-]{2,64}$'),
  target         text NOT NULL CHECK (length(target) BETWEEN 1 AND 128),
  metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_audit_events_created_idx ON platform_audit_events (created_at DESC, id DESC);

SELECT app.force_rls('public.provider_configs');
SELECT app.force_rls('public.system_settings');
SELECT app.force_rls('public.platform_audit_events');

-- Audit events are append-only.
CREATE FUNCTION app.platform_audit_events_immutable() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'platform_audit_events is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE TRIGGER platform_audit_events_append_only
  BEFORE UPDATE OR DELETE ON platform_audit_events
  FOR EACH ROW EXECUTE FUNCTION app.platform_audit_events_immutable();

REVOKE ALL ON FUNCTION app.platform_audit_events_immutable() FROM PUBLIC;

-- Super admin only via RLS for direct table operations.
GRANT SELECT, INSERT, UPDATE, DELETE ON provider_configs TO clinic_app;
CREATE POLICY app_super_admin ON provider_configs FOR ALL TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());

GRANT SELECT, INSERT, UPDATE ON system_settings TO clinic_app;
CREATE POLICY app_super_admin ON system_settings FOR ALL TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());

GRANT SELECT, INSERT ON platform_audit_events TO clinic_app;
CREATE POLICY app_super_admin_read ON platform_audit_events FOR SELECT TO clinic_app
  USING (app.is_super_admin());
CREATE POLICY app_super_admin_insert ON platform_audit_events FOR INSERT TO clinic_app
  WITH CHECK (app.is_super_admin() AND actor_user_id = app.current_user_id());

-- Runtime resolution for the API Worker (any request context): returns ciphertext only.
GRANT SELECT ON provider_configs, system_settings TO clinic_security;
CREATE POLICY security_read ON provider_configs FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_read ON system_settings FOR SELECT TO clinic_security USING (true);

CREATE FUNCTION app.runtime_integrations_snapshot() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'data_mode', coalesce((SELECT s.data_mode FROM public.system_settings s WHERE s.id = 1), 'synthetic'),
    'settings_version', coalesce((SELECT s.version FROM public.system_settings s WHERE s.id = 1), 1),
    'configs', coalesce(
      (SELECT jsonb_agg(jsonb_build_object(
        'kind', p.kind,
        'provider_id', p.provider_id,
        'enabled', p.enabled,
        'settings', p.settings,
        'secret_enc', p.secret_enc,
        'version', p.version
      ) ORDER BY p.kind) FROM public.provider_configs p),
      '[]'::jsonb
    )
  )
$$;

ALTER FUNCTION app.runtime_integrations_snapshot() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.runtime_integrations_snapshot() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.runtime_integrations_snapshot() TO clinic_app;
