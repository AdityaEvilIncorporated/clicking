-- T-082 · control 0013: remove a staff member, change a role, and always keep an active owner.
-- Ids, roles and the doctor's registration details only: no PHI.
--
-- A removed member keeps their row (active = false), so past prescriptions still find the doctor's
-- name and registration. The control 0004 trigger bumps clinic_sync_state in the same transaction,
-- so the API refreshes the signed membership mirror in the clinic's patient DB.

-- ───────────── A clinic never loses its last active owner ─────────────
-- Holds for every writer, not only the functions below. The clinic's clinic_sync_state row is the
-- lock: two owners leaving at the same time queue on it, and the second one counts the owners
-- after the first has committed (each statement here takes a new snapshot).

CREATE FUNCTION app.trg_keep_active_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM 1 FROM public.clinic_sync_state st WHERE st.clinic_id = OLD.clinic_id FOR UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM public.clinic_memberships m
     WHERE m.clinic_id = OLD.clinic_id AND m.role = 'owner' AND m.active
  ) THEN
    RAISE EXCEPTION 'a clinic needs at least one active owner'
      USING ERRCODE = 'check_violation', HINT = 'last_owner';
  END IF;
  RETURN NULL;
END
$$;

ALTER FUNCTION app.trg_keep_active_owner() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.trg_keep_active_owner() FROM PUBLIC;

CREATE TRIGGER clinic_memberships_keep_owner_update AFTER UPDATE ON clinic_memberships
  FOR EACH ROW
  WHEN (OLD.role = 'owner' AND OLD.active
        AND (NEW.role <> 'owner' OR NOT NEW.active OR NEW.clinic_id <> OLD.clinic_id))
  EXECUTE FUNCTION app.trg_keep_active_owner();
CREATE TRIGGER clinic_memberships_keep_owner_delete AFTER DELETE ON clinic_memberships
  FOR EACH ROW
  WHEN (OLD.role = 'owner' AND OLD.active)
  EXECUTE FUNCTION app.trg_keep_active_owner();

-- ───────────── Owner actions (called by the API as clinic_app) ─────────────
-- Both return no row when the membership is not an active one of the caller's current clinic.
-- Lock order is the member's row, then clinic_sync_state (the same as the triggers). The caller's
-- role is read after the locks, so an owner who was just removed cannot finish an action.

CREATE FUNCTION app.lock_clinic_member(p_clinic_id uuid, p_membership_id uuid)
RETURNS public.clinic_memberships
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_member public.clinic_memberships;
BEGIN
  SELECT m.* INTO v_member FROM public.clinic_memberships m
   WHERE m.id = p_membership_id AND m.clinic_id = p_clinic_id AND m.active
     FOR UPDATE;
  PERFORM 1 FROM public.clinic_sync_state st WHERE st.clinic_id = p_clinic_id FOR UPDATE;
  IF p_clinic_id IS DISTINCT FROM app.current_clinic_id()
     OR app.current_clinic_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'only a clinic owner can manage staff'
      USING ERRCODE = 'insufficient_privilege', HINT = 'not_owner';
  END IF;
  RETURN v_member;
END
$$;
REVOKE ALL ON FUNCTION app.lock_clinic_member(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app.change_clinic_member_role(
  p_clinic_id uuid,
  p_membership_id uuid,
  p_role text,
  p_doctor_profile jsonb DEFAULT NULL
) RETURNS TABLE (member_user_id uuid, previous_role text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_member public.clinic_memberships := app.lock_clinic_member(p_clinic_id, p_membership_id);
BEGIN
  IF v_member.id IS NULL THEN
    RETURN;
  END IF;
  IF v_member.role IS DISTINCT FROM p_role THEN
    UPDATE public.clinic_memberships
       SET role = p_role, doctor_profile = p_doctor_profile
     WHERE id = v_member.id;
  END IF;
  RETURN QUERY SELECT v_member.user_id, v_member.role;
END
$$;

-- Sessions belong to the user, not to a clinic. Someone who still works at another clinic (or a
-- super admin) stays signed in and simply loses this clinic; anyone else is signed out everywhere.
CREATE FUNCTION app.remove_clinic_member(p_clinic_id uuid, p_membership_id uuid)
RETURNS TABLE (member_user_id uuid, previous_role text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_member public.clinic_memberships := app.lock_clinic_member(p_clinic_id, p_membership_id);
BEGIN
  IF v_member.id IS NULL THEN
    RETURN;
  END IF;
  -- The last-owner trigger speaks first; an owner with a co-owner still can't remove themselves.
  UPDATE public.clinic_memberships SET active = false WHERE id = v_member.id;
  IF v_member.user_id = app.current_user_id() THEN
    RAISE EXCEPTION 'an owner cannot remove themselves'
      USING ERRCODE = 'check_violation', HINT = 'self_removal';
  END IF;

  DELETE FROM public.sessions s
   WHERE s.user_id = v_member.user_id
     AND NOT EXISTS (SELECT 1 FROM public.clinic_memberships m
                      WHERE m.user_id = v_member.user_id AND m.active)
     AND NOT EXISTS (SELECT 1 FROM public.users u
                      WHERE u.id = v_member.user_id AND u.is_super_admin);

  RETURN QUERY SELECT v_member.user_id, v_member.role;
END
$$;

REVOKE ALL ON FUNCTION app.change_clinic_member_role(uuid, uuid, text, jsonb),
  app.remove_clinic_member(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.change_clinic_member_role(uuid, uuid, text, jsonb),
  app.remove_clinic_member(uuid, uuid) TO clinic_app;
