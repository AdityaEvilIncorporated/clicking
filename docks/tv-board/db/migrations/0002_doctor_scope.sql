-- Dock tv-board · 0002: optional per-doctor scoping on paired waiting-room TV screens (T-166).
-- Keeps public.dk_tv_board_resolve_device(text) intact and adds v2 returning doctor_id.

ALTER TABLE public.dk_tv_board_devices
  ADD COLUMN doctor_id uuid NULL;

CREATE FUNCTION public.dk_tv_board_resolve_device_v2(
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
  doctor_id           uuid,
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
  doctor_id := v_dev.doctor_id;
  show_patient_name := v_dev.show_patient_name;
  show_qr_footer := v_dev.show_qr_footer;
  qr_checkin_enabled := v_qr;
  RETURN NEXT;
END
$$;

REVOKE ALL ON FUNCTION public.dk_tv_board_resolve_device_v2(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_tv_board_resolve_device_v2(text) TO clinic_app;
