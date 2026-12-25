-- T-141 · control 0034: two faults from the launch rehearsal (T-077).

-- ───────────── Real data stays real ─────────────
-- "Test data" is also what lets start-real.sh empty both databases, so going back to it could cost
-- every record. Only the migration login may still do it: no app role, and so nobody in the admin.
-- Runs as the caller, so current_user is who really asks.
CREATE FUNCTION app.system_settings_stay_real() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF pg_has_role(current_user, (SELECT c.relowner FROM pg_class c WHERE c.oid = TG_RELID), 'USAGE')
  THEN
    RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  RAISE EXCEPTION 'this system holds real data and cannot go back to test data'
    USING ERRCODE = 'insufficient_privilege', HINT = 'real_data';
END
$$;
CREATE TRIGGER system_settings_stay_real
  BEFORE UPDATE ON system_settings
  FOR EACH ROW
  WHEN (OLD.data_mode = 'real' AND (NEW.data_mode <> 'real' OR NEW.id <> OLD.id))
  EXECUTE FUNCTION app.system_settings_stay_real();
CREATE TRIGGER system_settings_keep_real
  BEFORE DELETE ON system_settings
  FOR EACH ROW WHEN (OLD.data_mode = 'real')
  EXECUTE FUNCTION app.system_settings_stay_real();

-- ───────────── A doctor's own signature ─────────────
-- Doctors can't write clinic_memberships, so their signature was stored and never linked. This
-- changes the signature on the caller's own active doctor membership and nothing else. It takes no
-- person's id, so it can't name anybody else. False: the caller is not a doctor here.
CREATE FUNCTION app.set_own_signature(p_clinic_id uuid, p_signature_url text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_clinic_id IS DISTINCT FROM app.current_clinic_id()
     OR p_signature_url IS NULL OR length(p_signature_url) NOT BETWEEN 1 AND 2048 THEN
    RETURN false;
  END IF;
  UPDATE public.clinic_memberships m
     SET doctor_profile = m.doctor_profile || jsonb_build_object('signature_url', p_signature_url)
   WHERE m.clinic_id = p_clinic_id
     AND m.user_id = app.current_user_id()
     AND m.role = 'doctor' AND m.active AND m.doctor_profile IS NOT NULL;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION app.system_settings_stay_real(), app.set_own_signature(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_own_signature(uuid, text) TO clinic_app;
