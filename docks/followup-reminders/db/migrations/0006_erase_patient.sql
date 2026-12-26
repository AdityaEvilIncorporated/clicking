-- Dock followup-reminders · 0006 (T-174): a patient's erasure clears this dock's rows too, also while the dock is off.

CREATE FUNCTION public.dk_followup_reminders_erase_patient(p_patient_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_clinic uuid := app.current_clinic_id();
BEGIN
  IF v_clinic IS NULL OR coalesce(app.current_clinic_role(), '') NOT IN ('owner', 'doctor') THEN
    RAISE EXCEPTION 'only an owner or doctor can erase a patient' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The reason is free text about the patient.
  UPDATE public.dk_followup_reminders_items i
     SET reason = NULL
   WHERE i.clinic_id = v_clinic AND i.patient_id = p_patient_id AND i.reason IS NOT NULL;
END
$$;
REVOKE ALL ON FUNCTION public.dk_followup_reminders_erase_patient(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_followup_reminders_erase_patient(uuid) TO clinic_app;
