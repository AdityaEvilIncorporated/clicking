-- T-157 · patient 0036: allow both clinic owners and doctors to edit the clinic letterhead
-- (style, accent color, badge, credentials, email, timings, validity, footer, logo) without
-- granting doctors write access to other clinic_settings columns.

GRANT SELECT, INSERT, UPDATE ON public.clinic_settings TO clinic_security;
DROP POLICY IF EXISTS security_all ON public.clinic_settings;
CREATE POLICY security_all ON public.clinic_settings
  FOR ALL TO clinic_security
  USING (true)
  WITH CHECK (true);

CREATE FUNCTION app.save_clinic_letterhead(p_letterhead jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_clinic uuid := app.current_clinic_id();
  v_role text := app.current_clinic_role();
  v_saved jsonb;
BEGIN
  IF v_clinic IS NULL OR v_role IS NULL OR v_role NOT IN ('owner', 'doctor') THEN
    RAISE EXCEPTION 'only an owner or doctor can update the letterhead'
      USING ERRCODE = 'insufficient_privilege', HINT = 'not_letterhead_editor';
  END IF;

  IF p_letterhead IS NULL OR jsonb_typeof(p_letterhead) <> 'object' THEN
    RAISE EXCEPTION 'letterhead must be a JSON object'
      USING ERRCODE = 'check_violation', HINT = 'invalid_letterhead';
  END IF;

  INSERT INTO public.clinic_settings (clinic_id, letterhead)
  VALUES (v_clinic, p_letterhead)
  ON CONFLICT (clinic_id) DO UPDATE
    SET letterhead = EXCLUDED.letterhead,
        updated_at = now()
  RETURNING letterhead INTO v_saved;

  RETURN v_saved;
END
$$;

ALTER FUNCTION app.save_clinic_letterhead(jsonb) OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.save_clinic_letterhead(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_clinic_letterhead(jsonb) TO clinic_app;
