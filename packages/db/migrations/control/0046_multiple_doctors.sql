-- T-186 · control 0046: "Multiple doctors" is a feature with a switch, which a deal can price like any
-- other. Zero PHI. Run it before the API that uses it.
--
-- The switch decides one thing: whether a clinic that has a doctor may add another. Doctors who are
-- there, and invitations that were sent, stay as they are. No deal had a limit on doctors before.

INSERT INTO docks (id, name, tier, description)
VALUES ('multi-doctor', 'Multiple doctors', 'v1',
        'The clinic can add more than one doctor. Doctors already there never depend on it.')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, tier = EXCLUDED.tier, description = EXCLUDED.description;

-- Every clinic could do this until now, so nothing changes until a switch is turned off.
INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
SELECT c.id, 'multi-doctor', true, 'override', 'Every clinic had this before it got a switch (T-186)'
  FROM clinics c
ON CONFLICT (clinic_id, dock_id) DO NOTHING;
INSERT INTO plan_docks (plan_id, dock_id)
SELECT p.id, 'multi-doctor' FROM plans p
ON CONFLICT DO NOTHING;

-- One rule for the clinic's owner and for the admin, for a new doctor, a changed role and an
-- invitation. A clinic that is stopped has no features at all, so it is not judged by them.
CREATE FUNCTION app.trg_multiple_doctors() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user uuid;
  v_email text;
BEGIN
  -- Only what a signed-in person does, not maintenance of the database.
  IF NEW.role <> 'doctor' OR app.current_user_id() IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'clinic_invites' THEN
    IF NEW.status <> 'pending' THEN RETURN NEW; END IF;
    v_email := NEW.email;
  ELSE
    IF NOT NEW.active THEN RETURN NEW; END IF;
    v_user := NEW.user_id;
    SELECT lower(u.email) INTO v_email FROM public.users u WHERE u.id = v_user;
  END IF;
  -- Two doctors added at the same moment wait for each other.
  PERFORM pg_advisory_xact_lock(hashtextextended('doctors:' || NEW.clinic_id::text, 0));
  IF app.clinic_is_stopped(NEW.clinic_id) OR app.dock_enabled(NEW.clinic_id, 'multi-doctor') THEN
    RETURN NEW;
  END IF;
  -- This person is a doctor here already, or was invited as one while that was allowed.
  IF EXISTS (SELECT 1 FROM public.clinic_memberships m
              WHERE m.clinic_id = NEW.clinic_id AND m.user_id = v_user AND m.role = 'doctor' AND m.active)
     OR EXISTS (SELECT 1 FROM public.clinic_invites i
                 WHERE i.clinic_id = NEW.clinic_id AND i.email = v_email AND i.role = 'doctor'
                   AND i.status = 'pending') THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.clinic_memberships m
              WHERE m.clinic_id = NEW.clinic_id AND m.role = 'doctor' AND m.active)
     OR EXISTS (SELECT 1 FROM public.clinic_invites i
                 WHERE i.clinic_id = NEW.clinic_id AND i.role = 'doctor' AND i.status = 'pending') THEN
    RAISE EXCEPTION 'this clinic may have one doctor'
      USING ERRCODE = 'check_violation', HINT = 'add_doctor_off';
  END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION app.trg_multiple_doctors() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.trg_multiple_doctors() FROM PUBLIC;

-- What the rule reads, with the function's own rights.
GRANT SELECT (id, email) ON users TO clinic_security;
GRANT SELECT (clinic_id, email, role, status) ON clinic_invites TO clinic_security;
CREATE POLICY security_read ON clinic_invites FOR SELECT TO clinic_security USING (true);

CREATE TRIGGER clinic_memberships_doctors BEFORE INSERT OR UPDATE OF role, active ON clinic_memberships
  FOR EACH ROW EXECUTE FUNCTION app.trg_multiple_doctors();
CREATE TRIGGER clinic_invites_doctors BEFORE INSERT OR UPDATE OF role, status ON clinic_invites
  FOR EACH ROW EXECUTE FUNCTION app.trg_multiple_doctors();
