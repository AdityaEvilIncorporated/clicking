-- Dock appointments · 0004 (T-174): a patient's erasure clears this dock's rows too, also while the dock is off.
-- Rows that were never linked to the patient (a visitor's own request) are found by phone number.
-- Runs before the patient's own row is cleared, because it reads the phone and name from there.

CREATE FUNCTION public.dk_appointments_erase_patient(p_patient_id uuid) RETURNS void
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

  UPDATE public.dk_appointments_bookings b
     SET patient_name = 'Erased Patient', patient_phone = '+910000000000', reason = NULL,
         -- A booking that never became a visit lets go of the patient, so that row can be deleted.
         patient_id = CASE WHEN b.encounter_id IS NULL THEN NULL ELSE b.patient_id END,
         updated_at = now()
   WHERE b.clinic_id = v_clinic
     AND (b.patient_id = p_patient_id
          OR (b.patient_id IS NULL AND b.patient_phone = v_phone AND v_phone <> '+910000000000'
              AND (NOT v_shared OR lower(btrim(b.patient_name)) = lower(btrim(v_name)))));
END
$$;
REVOKE ALL ON FUNCTION public.dk_appointments_erase_patient(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_appointments_erase_patient(uuid) TO clinic_app;
