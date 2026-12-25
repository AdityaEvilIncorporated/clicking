-- Dock tv-board · 0001: paired waiting-room TV screen devices + public device resolver.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_tv_board_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_tv_board_devices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id          uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  device_code        text NOT NULL UNIQUE CHECK (device_code ~ '^tv-[a-z0-9]{6,32}-[a-z0-9]{6,24}$'),
  label              text NOT NULL CHECK (btrim(label) <> '' AND length(label) <= 80),
  cabin_label        text NOT NULL DEFAULT 'Cabin 1' CHECK (btrim(cabin_label) <> '' AND length(cabin_label) <= 60),
  clinic_name        text NOT NULL DEFAULT 'Clinic' CHECK (btrim(clinic_name) <> '' AND length(clinic_name) <= 120),
  clinic_slug        text CHECK (clinic_slug IS NULL OR clinic_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  doctor_display     text CHECK (doctor_display IS NULL OR length(btrim(doctor_display)) <= 120),
  show_patient_name  boolean NOT NULL DEFAULT false,
  show_qr_footer     boolean NOT NULL DEFAULT true,
  last_seen_at       timestamptz,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dk_tv_board_devices_clinic_idx
  ON dk_tv_board_devices (clinic_id, created_at DESC);

SELECT app.enable_dock_rls('public.dk_tv_board_devices', 'tv-board');

-- Unauthenticated C3 device resolver (SECURITY DEFINER under migration_owner so dk_ table keeps
-- strictly ['dock_isolation', 'migration_owner'] policies). Validates dock enablement and caller
-- clinic context if present, updates last_seen_at, and returns non-sensitive display config only.
CREATE FUNCTION public.dk_tv_board_resolve_device(
  p_device_code text
)
RETURNS TABLE (
  clinic_id           uuid,
  device_code         text,
  label               text,
  cabin_label         text,
  clinic_name         text,
  clinic_slug         text,
  doctor_display      text,
  show_patient_name   boolean,
  show_qr_footer      boolean,
  qr_checkin_enabled  boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_ctx uuid;
  v_dev public.dk_tv_board_devices%ROWTYPE;
  v_qr  boolean := false;
BEGIN
  IF p_device_code IS NULL OR p_device_code !~ '^tv-[a-z0-9]{6,32}-[a-z0-9]{6,24}$' THEN
    RETURN;
  END IF;

  SELECT d.* INTO v_dev
    FROM public.dk_tv_board_devices d
   WHERE d.device_code = p_device_code
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_ctx := app.current_clinic_id();
  IF v_ctx IS NOT NULL AND v_ctx IS DISTINCT FROM v_dev.clinic_id THEN
    RAISE EXCEPTION 'not allowed for another clinic' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.clinic_docks_cache c
     WHERE c.clinic_id = v_dev.clinic_id
       AND c.dock_id = 'tv-board'
       AND (c.expires_at IS NULL OR c.expires_at > now())
  ) THEN
    RAISE EXCEPTION 'tv-board dock is not enabled' USING ERRCODE = '42501';
  END IF;

  UPDATE public.dk_tv_board_devices
     SET last_seen_at = now()
   WHERE id = v_dev.id;

  SELECT EXISTS (
    SELECT 1
      FROM public.clinic_docks_cache c
     WHERE c.clinic_id = v_dev.clinic_id
       AND c.dock_id = 'qr-checkin'
       AND (c.expires_at IS NULL OR c.expires_at > now())
  ) INTO v_qr;

  clinic_id := v_dev.clinic_id;
  device_code := v_dev.device_code;
  label := v_dev.label;
  cabin_label := v_dev.cabin_label;
  clinic_name := v_dev.clinic_name;
  clinic_slug := v_dev.clinic_slug;
  doctor_display := v_dev.doctor_display;
  show_patient_name := v_dev.show_patient_name;
  show_qr_footer := v_dev.show_qr_footer;
  qr_checkin_enabled := v_qr;
  RETURN NEXT;
END
$$;

REVOKE ALL ON FUNCTION public.dk_tv_board_resolve_device(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_tv_board_resolve_device(text) TO clinic_app;
