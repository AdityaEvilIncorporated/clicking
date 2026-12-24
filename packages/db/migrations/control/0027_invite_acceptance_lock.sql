-- T-129 · control 0027: an invitation is the only way staff get into a clinic, so accepting one must
-- never win against withdrawing it. The loop read the waiting invitations without locking them: one
-- withdrawn a moment later still gave access, and its status went back to "accepted".
-- Same function as control 0008, with FOR UPDATE: the loop waits for a withdrawal in progress and
-- then skips the invitation, because it is no longer pending. No data changes.

CREATE OR REPLACE FUNCTION app.accept_clinic_invites() RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user_id uuid := app.current_user_id();
  v_email text;
  v_accepted integer := 0;
  r record;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN 0;
  END IF;
  SELECT u.email INTO v_email FROM public.users u WHERE u.id = v_user_id;
  IF v_email IS NULL THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT id, clinic_id, role, doctor_profile
      FROM public.clinic_invites
     WHERE email = lower(v_email) AND status = 'pending'
     ORDER BY id
       FOR UPDATE
  LOOP
    -- DO NOTHING: someone who was removed keeps an inactive row, and an old invitation leaves it so.
    INSERT INTO public.clinic_memberships (clinic_id, user_id, role, doctor_profile, active)
    VALUES (r.clinic_id, v_user_id, r.role, r.doctor_profile, true)
    ON CONFLICT (clinic_id, user_id) DO NOTHING;

    UPDATE public.clinic_invites
       SET status = 'accepted', accepted_at = now()
     WHERE id = r.id;
    v_accepted := v_accepted + 1;
  END LOOP;

  RETURN v_accepted;
END
$$;
