-- T-044 · patient 0014: narrow SECURITY DEFINER queue projection for public C3 waiting-room TV board.
-- Runs as clinic_security (non-superuser safe per L-042). Only operates when app.dock_enabled(clinic_id, 'tv-board')
-- is true, returns ONLY today's (IST) active in_consult token and next 5 waiting tokens, and suppresses
-- patient names completely unless p_include_names is explicitly true. Zero phone numbers, allergies, or clinical notes.

CREATE FUNCTION app.lookup_tv_board_queue(
  p_clinic_id      uuid,
  p_include_names  boolean DEFAULT false
)
RETURNS TABLE (
  encounter_id  uuid,
  token_number  integer,
  status        text,
  display_name  text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_ctx uuid;
BEGIN
  v_ctx := app.current_clinic_id();
  IF v_ctx IS NOT NULL AND v_ctx IS DISTINCT FROM p_clinic_id THEN
    RAISE EXCEPTION 'not allowed for another clinic' USING ERRCODE = '42501';
  END IF;
  IF p_clinic_id IS NULL OR NOT app.dock_enabled(p_clinic_id, 'tv-board') THEN
    RAISE EXCEPTION 'tv-board dock is not enabled' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  (
    SELECT
      e.id AS encounter_id,
      e.token_number,
      e.status,
      CASE
        WHEN coalesce(p_include_names, false)
          THEN coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'Patient')
        ELSE NULL
      END AS display_name
    FROM public.encounters e
    JOIN public.patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
    WHERE e.clinic_id = p_clinic_id
      AND e.status = 'in_consult'
      AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    ORDER BY e.created_at DESC, e.token_number DESC
    LIMIT 1
  )
  UNION ALL
  (
    SELECT
      e.id AS encounter_id,
      e.token_number,
      e.status,
      CASE
        WHEN coalesce(p_include_names, false)
          THEN coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'Patient')
        ELSE NULL
      END AS display_name
    FROM public.encounters e
    JOIN public.patients p ON p.clinic_id = e.clinic_id AND p.id = e.patient_id
    WHERE e.clinic_id = p_clinic_id
      AND e.status = 'waiting'
      AND (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    ORDER BY e.queue_position ASC NULLS LAST, e.token_number ASC, e.created_at ASC
    LIMIT 5
  );
END
$$;

ALTER FUNCTION app.lookup_tv_board_queue(uuid, boolean) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.lookup_tv_board_queue(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_tv_board_queue(uuid, boolean) TO clinic_app;
