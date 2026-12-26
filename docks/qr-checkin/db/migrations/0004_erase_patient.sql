-- Dock qr-checkin · 0004 (T-174): a patient's erasure clears this dock's rows too, also while the dock is off.
-- Rows that were never linked to the patient (a visitor's own request) are found by phone number.
-- Runs before the patient's own row is cleared, because it reads the phone and name from there.

CREATE FUNCTION public.dk_qr_checkin_erase_patient(p_patient_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_clinic uuid := app.current_clinic_id();
  v_name   text;
  v_phone  text;
  v_shared boolean;
BEGIN
  IF v_clinic IS NULL OR coalesce(app.current_clinic_role(), '') NOT IN ('owner', 'doctor') THEN
    RAISE EXCEPTION 'only an owner or doctor can erase a patient' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT p.full_name, p.phone INTO v_name, v_phone
    FROM public.patients p
   WHERE p.clinic_id = v_clinic AND p.id = p_patient_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- A family often shares one number. Then the name has to match as well.
  SELECT EXISTS (
    SELECT 1 FROM public.patients o
     WHERE o.clinic_id = v_clinic AND o.phone = v_phone AND o.id <> p_patient_id
  ) INTO v_shared;

  UPDATE public.dk_qr_checkin_submissions s
     SET full_name = 'Erased Patient', phone = '+910000000000',
         age_years = NULL, sex = NULL, symptom_chip = NULL
   WHERE s.clinic_id = v_clinic
     AND (s.patient_id = p_patient_id
          OR (s.patient_id IS NULL AND s.phone = v_phone AND v_phone <> '+910000000000'
              AND (NOT v_shared OR lower(btrim(s.full_name)) = lower(btrim(v_name)))));
END
$$;
REVOKE ALL ON FUNCTION public.dk_qr_checkin_erase_patient(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_qr_checkin_erase_patient(uuid) TO clinic_app;
