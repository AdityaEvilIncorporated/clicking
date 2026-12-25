-- Dock ambient-scribe · 0003: abandoned recordings are wiped 30 seconds earlier (T-127).
-- The sweeper now waits 3.5 min after the last chunk or keepalive instead of 4, so this check goes
-- from 3.5 to 3 min and still leaves 30 s for clocks that differ. Everything else in the function
-- is as in 0001. CREATE OR REPLACE keeps its owner and grants (clinic_storage_sweeper only).

CREATE OR REPLACE FUNCTION public.dk_ambient_scribe_record_sweep(
  p_clinic_id uuid, p_session_id uuid, p_reason text, p_objects integer
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_due boolean;
  v_ctx uuid;
BEGIN
  v_ctx := app.current_clinic_id();
  IF v_ctx IS NOT NULL AND v_ctx IS DISTINCT FROM p_clinic_id THEN
    RAISE EXCEPTION 'not allowed for another clinic' USING ERRCODE = '42501';
  END IF;
  IF p_reason NOT IN ('sweeper_finished', 'sweeper_idle', 'orphan') THEN
    RAISE EXCEPTION 'invalid sweep reason' USING ERRCODE = '22023';
  END IF;
  IF p_objects IS NULL OR p_objects < 0 OR p_objects > 100000 THEN
    RAISE EXCEPTION 'invalid object count' USING ERRCODE = '22023';
  END IF;

  SELECT (s.finished_at IS NOT NULL OR s.discarded_at IS NOT NULL OR s.wiped_at IS NOT NULL
          OR s.last_seen_at <= now() - interval '180 seconds'
          OR s.started_at <= now() - interval '90 minutes')
    INTO v_due
    FROM public.dk_ambient_scribe_sessions s
   WHERE s.id = p_session_id AND s.clinic_id = p_clinic_id
   FOR UPDATE;
  IF v_due IS NULL OR NOT v_due THEN
    RETURN false;
  END IF;

  UPDATE public.dk_ambient_scribe_sessions
     SET wiped_at = now(), wipe_reason = p_reason
   WHERE id = p_session_id AND clinic_id = p_clinic_id AND wiped_at IS NULL;

  INSERT INTO public.audit_logs (clinic_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (p_clinic_id, NULL, 'scribe.audio_wiped', 'scribe_session', p_session_id,
          jsonb_build_object('reason', p_reason, 'objects', p_objects, 'by', 'sweeper'));
  RETURN true;
END
$$;
