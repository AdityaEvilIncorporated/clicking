-- T-114 · control 0019: an owner corrects a doctor's registration details without changing the
-- doctor's role. Before this the only way was to change the role twice.

-- No row when the membership is not an active doctor of the caller's current clinic. The signature
-- is the doctor's own upload, so it is kept.
CREATE FUNCTION app.set_doctor_details(
  p_clinic_id uuid,
  p_membership_id uuid,
  p_doctor_profile jsonb
) RETURNS TABLE (member_user_id uuid, previous_profile jsonb)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_member public.clinic_memberships := app.lock_clinic_member(p_clinic_id, p_membership_id);
BEGIN
  IF v_member.id IS NULL OR v_member.role <> 'doctor' THEN
    RETURN;
  END IF;
  UPDATE public.clinic_memberships
     SET doctor_profile = p_doctor_profile
           || jsonb_build_object('signature_url', v_member.doctor_profile -> 'signature_url')
   WHERE id = v_member.id;
  RETURN QUERY SELECT v_member.user_id, v_member.doctor_profile;
END
$$;

REVOKE ALL ON FUNCTION app.set_doctor_details(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_doctor_details(uuid, uuid, jsonb) TO clinic_app;
