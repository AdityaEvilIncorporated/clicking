-- T-053 · control 0023: which clinics Soma sends WhatsApp messages for. Zero PHI.
--
-- One number (AnAtom's) sends for every clinic, and Meta bills AnAtom, so only a Super Admin turns
-- a clinic on and sets how many messages it may send in a calendar month (IST). No row = off.

CREATE TABLE clinic_whatsapp (
  clinic_id      uuid PRIMARY KEY REFERENCES clinics (id),
  enabled        boolean NOT NULL DEFAULT false,
  monthly_limit  integer NOT NULL DEFAULT 1000 CHECK (monthly_limit BETWEEN 0 AND 20000),
  updated_by     uuid REFERENCES users (id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

SELECT app.force_rls('public.clinic_whatsapp');
GRANT SELECT, INSERT, UPDATE ON clinic_whatsapp TO clinic_app;
CREATE POLICY app_super_admin ON clinic_whatsapp FOR ALL TO clinic_app
  USING (app.is_super_admin())
  WITH CHECK (app.is_super_admin() AND updated_by = app.current_user_id());
GRANT SELECT ON clinic_whatsapp TO clinic_security;
CREATE POLICY security_read ON clinic_whatsapp FOR SELECT TO clinic_security USING (true);

-- Everything the every-minute sender needs from this database, in one query. The connection's
-- secret stays encrypted, as in app.runtime_integrations_snapshot().
CREATE FUNCTION app.whatsapp_runtime() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'snapshot', app.runtime_integrations_snapshot(),
    'clinics', coalesce(
      (SELECT jsonb_agg(jsonb_build_object(
                'id', w.clinic_id, 'name', c.name,
                'enabled', w.enabled, 'monthly_limit', w.monthly_limit) ORDER BY w.clinic_id)
         FROM public.clinic_whatsapp w JOIN public.clinics c ON c.id = w.clinic_id),
      '[]'::jsonb)
  )
$$;
ALTER FUNCTION app.whatsapp_runtime() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.whatsapp_runtime() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.whatsapp_runtime() TO clinic_app;
