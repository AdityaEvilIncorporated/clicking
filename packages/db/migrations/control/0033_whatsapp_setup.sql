-- T-133 · control 0033: automatic WhatsApp is set up from a list, and real messages need a yes.
-- Zero PHI. It is number 0033, not 0029, because 0030 is already in use.
--
-- With real data, nothing leaves for any clinic until a Super Admin has said yes for exactly the
-- keys saved now, and has ticked that Meta stores the number's messages in India. The yes is
-- worked out here on every read, so saving other keys, turning the connection off or taking the
-- tick away ends it at once. Off for everyone after this migration.

CREATE TABLE whatsapp_live (
  id                    integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- The version of the saved connection the yes was given for. NULL = no.
  config_version        integer,
  -- What a Super Admin did at Meta, which Soma cannot check. All but the first belong to one
  -- number, so each holds the phone number ID (Meta's own id, not a phone number).
  business_verified_at  timestamptz,
  india_storage_for     text,
  webhook_set_for       text,
  texts_approved_for    text,
  arrived_for           text,
  -- Meta itself has called the callback address with the right token.
  webhook_seen_for      text,
  -- The last test message. The number it went to is not kept.
  test_id               uuid,
  test_for              text,
  test_status           text CHECK (test_status IN ('waiting', 'sent', 'delivered', 'read', 'failed')),
  test_reason           text CHECK (test_reason ~ '^[a-z0-9_]{2,40}$'),
  test_at               timestamptz,
  updated_by            uuid REFERENCES users (id),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
INSERT INTO whatsapp_live (id) VALUES (1);

SELECT app.force_rls('public.whatsapp_live');
GRANT SELECT ON whatsapp_live TO clinic_app;
GRANT UPDATE (config_version, business_verified_at, india_storage_for, webhook_set_for, texts_approved_for,
              arrived_for, test_id, test_for, test_status, test_reason, test_at, updated_by, updated_at)
  ON whatsapp_live TO clinic_app;
CREATE POLICY app_super_read ON whatsapp_live FOR SELECT TO clinic_app USING (app.is_super_admin());
CREATE POLICY app_super_change ON whatsapp_live FOR UPDATE TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin() AND updated_by = app.current_user_id());
GRANT SELECT, UPDATE ON whatsapp_live TO clinic_security;
CREATE POLICY security_all ON whatsapp_live FOR ALL TO clinic_security USING (true) WITH CHECK (true);

-- May the yes stand for this saved version, with this storage tick?
CREATE FUNCTION app.whatsapp_yes_holds(p_version integer, p_india_storage_for text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.provider_configs p
     WHERE p.kind = 'whatsapp' AND p.provider_id = 'meta_cloud' AND p.enabled
       AND p.secret_enc IS NOT NULL AND p.version = p_version
       AND p.settings ->> 'phoneNumberId' = p_india_storage_for)
$$;

CREATE FUNCTION app.trg_whatsapp_live_rules() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.config_version IS NULL THEN RETURN NEW; END IF;
  IF NEW.config_version IS NOT DISTINCT FROM OLD.config_version THEN
    -- Another field changed. A yes that no longer holds is cleared, so that it can't come back by
    -- itself when the tick does.
    IF NOT app.whatsapp_yes_holds(NEW.config_version, NEW.india_storage_for) THEN
      NEW.config_version := NULL;
    END IF;
  ELSIF NOT app.whatsapp_yes_holds(NEW.config_version, NEW.india_storage_for) THEN
    RAISE EXCEPTION 'real WhatsApp messages need the saved keys and storage in India'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER whatsapp_live_rules BEFORE UPDATE ON whatsapp_live
  FOR EACH ROW EXECUTE FUNCTION app.trg_whatsapp_live_rules();

-- The saved version that may send real messages now, or NULL.
CREATE FUNCTION app.whatsapp_real_version() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT l.config_version FROM public.whatsapp_live l
   WHERE l.id = 1 AND app.whatsapp_yes_holds(l.config_version, l.india_storage_for)
$$;

-- Called by the public callback once Meta has proven the verify token.
CREATE FUNCTION app.whatsapp_webhook_seen(p_phone_number_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.whatsapp_live SET webhook_seen_for = p_phone_number_id
   WHERE id = 1 AND webhook_seen_for IS DISTINCT FROM p_phone_number_id
     AND EXISTS (SELECT 1 FROM public.provider_configs p
                  WHERE p.kind = 'whatsapp' AND p.enabled AND p.settings ->> 'phoneNumberId' = p_phone_number_id)
$$;

-- What happened to the test message: Meta's answer, and later its callback. A state only moves
-- forward; only an unknown outcome can still turn out well.
CREATE FUNCTION app.whatsapp_test_status(p_test_id uuid, p_status text, p_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  l public.whatsapp_live;
  v_rank CONSTANT text[] := ARRAY['waiting', 'sent', 'delivered', 'read'];
BEGIN
  IF p_status NOT IN ('sent', 'delivered', 'read', 'failed') THEN RETURN false; END IF;
  SELECT * INTO l FROM public.whatsapp_live x WHERE x.id = 1 AND x.test_id = p_test_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_status = 'failed' THEN
    IF l.test_status NOT IN ('waiting', 'sent') THEN RETURN false; END IF;
  ELSIF l.test_status = 'failed' THEN
    IF l.test_reason IS DISTINCT FROM 'unknown' THEN RETURN false; END IF;
  ELSIF array_position(v_rank, p_status) <= array_position(v_rank, l.test_status) THEN
    RETURN false;
  END IF;
  UPDATE public.whatsapp_live
     SET test_status = p_status,
         test_reason = CASE WHEN p_status = 'failed' THEN coalesce(p_reason, 'meta_error') END,
         arrived_for = CASE WHEN p_status IN ('delivered', 'read') THEN l.test_for ELSE arrived_for END
   WHERE id = 1;
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION app.whatsapp_yes_holds(integer, text), app.trg_whatsapp_live_rules(),
  app.whatsapp_real_version(), app.whatsapp_webhook_seen(text),
  app.whatsapp_test_status(uuid, text, text) FROM PUBLIC;
ALTER FUNCTION app.whatsapp_yes_holds(integer, text) OWNER TO clinic_security;
ALTER FUNCTION app.whatsapp_real_version() OWNER TO clinic_security;
ALTER FUNCTION app.whatsapp_webhook_seen(text) OWNER TO clinic_security;
ALTER FUNCTION app.whatsapp_test_status(uuid, text, text) OWNER TO clinic_security;
GRANT EXECUTE ON FUNCTION app.whatsapp_yes_holds(integer, text), app.whatsapp_real_version(),
  app.whatsapp_webhook_seen(text), app.whatsapp_test_status(uuid, text, text) TO clinic_app;

-- As in control 0010, plus the version that may send real messages. Every sender reads this.
CREATE OR REPLACE FUNCTION app.runtime_integrations_snapshot() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'data_mode', coalesce((SELECT s.data_mode FROM public.system_settings s WHERE s.id = 1), 'synthetic'),
    'settings_version', coalesce((SELECT s.version FROM public.system_settings s WHERE s.id = 1), 1),
    'whatsapp_real_version', app.whatsapp_real_version(),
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

-- As in control 0023, but with real data and no yes every clinic counts as off here already.
CREATE OR REPLACE FUNCTION app.whatsapp_runtime() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'snapshot', app.runtime_integrations_snapshot(),
    'clinics', coalesce(
      (SELECT jsonb_agg(jsonb_build_object(
                'id', w.clinic_id, 'name', c.name,
                'enabled', w.enabled AND (app.whatsapp_real_version() IS NOT NULL
                  OR NOT EXISTS (SELECT 1 FROM public.system_settings s WHERE s.id = 1 AND s.data_mode = 'real')),
                'monthly_limit', w.monthly_limit) ORDER BY w.clinic_id)
         FROM public.clinic_whatsapp w JOIN public.clinics c ON c.id = w.clinic_id),
      '[]'::jsonb)
  )
$$;
