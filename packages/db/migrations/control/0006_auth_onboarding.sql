-- T-009 · control 0006: Better Auth two-factor (admin TOTP) and clinic self-onboarding.
-- Ported from AGY's flat 0005_auth_onboarding.sql (PR 16) to the D-024 control plane. Zero PHI:
-- the clinic's settings/letterhead and the onboarding audit row live in the patient DB
-- (patient 0009, written by the API through getClinicDb after this function commits).

-- ───────────── Better Auth twoFactor plugin ─────────────

ALTER TABLE users ADD COLUMN two_factor_enabled boolean NOT NULL DEFAULT false;

-- Better Auth flips this when TOTP is verified/disabled. is_super_admin stays out of its reach.
GRANT INSERT (two_factor_enabled), UPDATE (two_factor_enabled) ON users TO clinic_auth;

CREATE TABLE two_factors (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Encrypted by Better Auth with BETTER_AUTH_SECRET (symmetric), never plaintext.
  secret                      text NOT NULL,
  backup_codes                text NOT NULL,
  verified                    boolean NOT NULL DEFAULT true,
  failed_verification_count   integer NOT NULL DEFAULT 0 CHECK (failed_verification_count >= 0),
  locked_until                timestamptz
);
CREATE INDEX two_factors_user_id_idx ON two_factors (user_id);
CREATE INDEX two_factors_secret_idx ON two_factors (secret);

SELECT app.force_rls('public.two_factors');
GRANT SELECT, INSERT, UPDATE, DELETE ON two_factors TO clinic_auth;
CREATE POLICY auth_all ON two_factors FOR ALL TO clinic_auth USING (true) WITH CHECK (true);
-- clinic_app gets nothing on two_factors: it reads users.two_factor_enabled only.

-- ───────────── Self-onboarding ─────────────
-- clinic_app may INSERT clinics only as a super admin (control 0003). A signed-in user creates
-- their own clinic through this function instead: the clinic, their OWNER membership and the
-- pilot subscription, atomically. The existing triggers (control 0004) create the clinic's
-- clinic_sync_state row and bump its version for the membership and subscription, so the
-- patient DB mirror picks up the clinic and its owner at the API's next ensureFresh().
--
-- Owned by the migration owner (whose migration_owner policies from app.force_rls() allow the
-- inserts); callable by clinic_app only. Ids, names and the region only: no PHI.

CREATE FUNCTION app.create_clinic_with_owner(
  p_name text,
  p_slug text,
  p_city text DEFAULT NULL,
  p_state text DEFAULT NULL,
  p_data_region text DEFAULT 'ap-mumbai-1'
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user_id uuid := app.current_user_id();
  v_clinic_id uuid;
  v_plan_id uuid;
  v_owned int;
BEGIN
  IF v_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_user_id) THEN
    RAISE EXCEPTION 'authentication required to create a clinic'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Abuse guard: a normal account may own at most 3 clinics (1–5 doctor practices).
  SELECT count(*) INTO v_owned
    FROM public.clinic_memberships m
   WHERE m.user_id = v_user_id AND m.role = 'owner' AND m.active;
  IF v_owned >= 3
     AND NOT coalesce((SELECT u.is_super_admin FROM public.users u WHERE u.id = v_user_id), false) THEN
    RAISE EXCEPTION 'clinic limit reached for this account'
      USING ERRCODE = 'check_violation', HINT = 'clinic_limit';
  END IF;

  INSERT INTO public.clinics (name, slug, city, state, data_region)
  VALUES (p_name, p_slug, p_city, p_state, p_data_region)
  RETURNING id INTO v_clinic_id;

  INSERT INTO public.clinic_memberships (clinic_id, user_id, role, doctor_profile)
  VALUES (v_clinic_id, v_user_id, 'owner', NULL);

  SELECT p.id INTO v_plan_id FROM public.plans p WHERE p.key = 'mvp_pilot' AND p.active LIMIT 1;
  IF v_plan_id IS NOT NULL THEN
    INSERT INTO public.clinic_subscriptions (clinic_id, plan_id, status)
    VALUES (v_clinic_id, v_plan_id, 'active');
  END IF;

  RETURN v_clinic_id;
END
$$;

REVOKE ALL ON FUNCTION app.create_clinic_with_owner(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_clinic_with_owner(text, text, text, text, text) TO clinic_app;
