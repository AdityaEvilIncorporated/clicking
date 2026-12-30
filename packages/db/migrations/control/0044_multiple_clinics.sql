-- T-184 · control 0044: "Multiple clinics" is a feature with a switch. Zero PHI. Run it before the API
-- that uses it: that API asks app.may_add_clinic() with every session.
--
-- The switch decides one thing: whether the clinic's owner may add another clinic. Clinics that exist
-- keep working, and switching between them never depends on it. An owner of several clinics may add one
-- while the switch is on in any of them, so a new clinic does not need the feature itself.
--
-- A clinic that somebody adds next to one they already work in stays closed until AnAtom has set its
-- price and its owner has accepted the agreement (the owner of Soma chose this on 31 December 2026).
-- Clinics that exist, and the first clinic of a new person, are not touched.

INSERT INTO docks (id, name, tier, description)
VALUES ('multi-location', 'Multiple clinics', 'v1',
        'The owner can add another clinic, up to 3. Clinics they already have never depend on it.')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, tier = EXCLUDED.tier, description = EXCLUDED.description;

-- Until now every owner could add clinics, so nothing changes for a clinic until its switch is turned
-- off. Templates get it too: they are only copied into new deals.
INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, reason)
SELECT c.id, 'multi-location', true, 'override', 'Every clinic had this before it got a switch (T-184)'
  FROM clinics c
ON CONFLICT (clinic_id, dock_id) DO NOTHING;
INSERT INTO plan_docks (plan_id, dock_id)
SELECT p.id, 'multi-location' FROM plans p
ON CONFLICT DO NOTHING;

-- Whether the signed-in person may add a clinic now. The first one never needs the switch.
CREATE FUNCTION app.may_add_clinic() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT app.current_user_id() IS NOT NULL
     AND (count(*) = 0
          OR ((count(*) < 3 OR coalesce(app.is_super_admin(), false))
              AND bool_or(app.dock_enabled(m.clinic_id, 'multi-location'))))
    FROM public.clinic_memberships m
   WHERE m.user_id = app.current_user_id() AND m.role = 'owner' AND m.active
$$;
ALTER FUNCTION app.may_add_clinic() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.may_add_clinic() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.may_add_clinic() TO clinic_app, CURRENT_USER;

-- Clinics that were added and may not be used before their owner has agreed. Zero PHI. Only the
-- database's own functions read or write it.
CREATE TABLE clinics_to_open (
  clinic_id  uuid PRIMARY KEY REFERENCES clinics (id),
  added_by   uuid NOT NULL REFERENCES users (id),
  added_at   timestamptz NOT NULL DEFAULT now(),
  -- When its owner agreed. NULL: closed.
  opened_at  timestamptz
);
SELECT app.force_rls('public.clinics_to_open');
GRANT SELECT, INSERT, UPDATE ON clinics_to_open TO clinic_security;
CREATE POLICY security_all ON clinics_to_open FOR ALL TO clinic_security USING (true) WITH CHECK (true);
-- Its features in the patient database follow at once.
CREATE TRIGGER clinics_to_open_sync AFTER INSERT OR UPDATE OR DELETE ON clinics_to_open
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_bump();

-- As in control 0006, and: refused when the switch is off, and closed at first unless it is the
-- person's first clinic.
CREATE OR REPLACE FUNCTION app.create_clinic_with_owner(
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
  v_waits boolean;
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
  IF NOT app.may_add_clinic() THEN
    RAISE EXCEPTION 'adding clinics is switched off for this account'
      USING ERRCODE = 'check_violation', HINT = 'add_clinic_off';
  END IF;

  v_waits := EXISTS (SELECT 1 FROM public.clinic_memberships m WHERE m.user_id = v_user_id AND m.active);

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

  IF v_waits THEN
    INSERT INTO public.clinics_to_open (clinic_id, added_by) VALUES (v_clinic_id, v_user_id);
  END IF;

  RETURN v_clinic_id;
END
$$;

-- ───────────── Closed until the owner has agreed ─────────────

-- As in control 0036, and: a clinic that is not open yet has no features either, so its public pages
-- (booking, check-in, waiting room) are closed too.
CREATE OR REPLACE FUNCTION app.clinic_is_stopped(p_clinic_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM public.clinics_to_open t
                  WHERE t.clinic_id = p_clinic_id AND t.opened_at IS NULL)
  OR coalesce((
    SELECT (
      s.status = 'paused'
      OR (s.status = 'cancelled' AND (s.ends_at IS NULL OR s.ends_at <= now()))
      OR (s.status = 'past_due' AND s.ends_at IS NOT NULL AND s.ends_at <= now())
    )
    FROM public.clinic_subscriptions s
    WHERE s.clinic_id = p_clinic_id
    ORDER BY s.created_at DESC, s.id DESC
    LIMIT 1
  ), false)
$$;

-- What a member meets on opening the clinic. As in control 0042, and 'price': the clinic is closed and
-- its owner is not asked yet, because AnAtom sets the price first.
CREATE OR REPLACE FUNCTION app.agreement_state(p_clinic_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN r.must_agree_first THEN 'first'
              WHEN t.clinic_id IS NOT NULL THEN CASE WHEN r.id IS NULL THEN 'price' ELSE 'first' END
              WHEN r.id IS NOT NULL AND m.role = 'owner' THEN 'asked' END
    FROM public.clinic_memberships m
    LEFT JOIN public.clinic_agreement_requests r ON r.clinic_id = m.clinic_id AND r.closed_at IS NULL
    LEFT JOIN public.clinics_to_open t ON t.clinic_id = m.clinic_id AND t.opened_at IS NULL
   WHERE m.clinic_id = p_clinic_id AND m.user_id = app.current_user_id() AND m.active
$$;

-- As in control 0042, and: such a clinic has an owner already, and must agree first all the same.
CREATE OR REPLACE FUNCTION app.ask_agreement(p_clinic_id uuid, p_months integer, p_signed boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_first boolean;
  v_id uuid;
BEGIN
  IF NOT app.is_super_admin() THEN
    RAISE EXCEPTION 'only a super admin can do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('agreement:' || p_clinic_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.agreement_provider)
     OR NOT EXISTS (SELECT 1 FROM public.clinic_deals d WHERE d.clinic_id = p_clinic_id) THEN
    RETURN NULL;
  END IF;
  -- Asked again with other terms: a clinic that had to agree first still has to.
  UPDATE public.clinic_agreement_requests SET closed_at = now()
   WHERE clinic_id = p_clinic_id AND closed_at IS NULL RETURNING must_agree_first INTO v_first;
  v_first := EXISTS (
    SELECT 1 FROM public.clinics_to_open t WHERE t.clinic_id = p_clinic_id AND t.opened_at IS NULL)
  OR coalesce(v_first, NOT EXISTS (
    SELECT 1 FROM public.clinic_memberships m
     WHERE m.clinic_id = p_clinic_id AND m.role = 'owner' AND m.active));
  INSERT INTO public.clinic_agreement_requests
    (clinic_id, price_fixed_months, medicine_details_signed, must_agree_first, asked_by)
  VALUES (p_clinic_id, p_months, p_signed, v_first, app.current_user_id())
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- As in control 0042, and: the clinic opens.
CREATE OR REPLACE FUNCTION app.agree_to_agreement(
  p_request_id uuid, p_deal_id uuid, p_text_version text, p_document jsonb, p_sha256 text,
  p_full_name text, p_clinic_address text, p_voice boolean, p_ip text, p_browser text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_clinic uuid := app.current_clinic_id();
  v_id uuid;
BEGIN
  IF app.current_clinic_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'only the clinic owner can agree' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('agreement:' || v_clinic::text, 0));
  IF p_deal_id IS DISTINCT FROM (SELECT d.id FROM public.clinic_deals d WHERE d.clinic_id = v_clinic
                                  ORDER BY d.version DESC LIMIT 1) THEN
    RETURN NULL;
  END IF;
  UPDATE public.clinic_agreement_requests SET closed_at = now()
   WHERE id = p_request_id AND clinic_id = v_clinic AND closed_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.clinic_agreements
    (clinic_id, request_id, deal_id, text_version, document, sha256, user_id, email, full_name,
     clinic_address, voice_outside_india, ip_address, browser)
  SELECT v_clinic, p_request_id, p_deal_id, p_text_version, p_document, p_sha256, u.id,
         lower(u.email), btrim(p_full_name), btrim(p_clinic_address), p_voice, p_ip, left(p_browser, 400)
    FROM public.users u WHERE u.id = app.current_user_id()
  RETURNING id INTO v_id;
  UPDATE public.clinics_to_open SET opened_at = now() WHERE clinic_id = v_clinic AND opened_at IS NULL;
  INSERT INTO public.platform_audit_events (actor_user_id, action, target, metadata)
  VALUES (app.current_user_id(), 'agreement.agreed', 'clinic:' || v_clinic,
          jsonb_build_object('agreement_id', v_id, 'before', NULL,
                             'after', jsonb_build_object('text_version', p_text_version,
                                                         'voice_outside_india', p_voice)));
  RETURN v_id;
END
$$;

-- As in control 0042, and 'to_open': the clinic is closed until its owner has agreed.
CREATE OR REPLACE FUNCTION app.agreement_facts(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'clinic', jsonb_build_object('name', c.name, 'address', c.address),
    'provider', (SELECT to_jsonb(p) - 'id' - 'updated_by' - 'updated_at' FROM public.agreement_provider p),
    'deal', to_jsonb(d),
    -- In the deal and not switched off, or switched on for good outside it. A trial is no promise.
    'features', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name) ORDER BY k.id)
        FROM public.docks k
        LEFT JOIN public.clinic_dock_overrides o ON o.clinic_id = c.id AND o.dock_id = k.id
             AND (o.expires_at IS NULL OR o.expires_at > now())
       WHERE CASE WHEN d.features ? k.id THEN o.enabled IS NOT FALSE
                  ELSE coalesce(o.enabled AND o.expires_at IS NULL, false) END), '[]'::jsonb),
    'request', (SELECT to_jsonb(r) FROM public.clinic_agreement_requests r
                 WHERE r.clinic_id = c.id AND r.closed_at IS NULL),
    'to_open', EXISTS (SELECT 1 FROM public.clinics_to_open t
                        WHERE t.clinic_id = c.id AND t.opened_at IS NULL),
    'has_owner', EXISTS (SELECT 1 FROM public.clinic_memberships m
                          WHERE m.clinic_id = c.id AND m.role = 'owner' AND m.active))
    FROM public.clinics c
    LEFT JOIN LATERAL (SELECT x.* FROM public.clinic_deals x WHERE x.clinic_id = c.id
                        ORDER BY x.version DESC LIMIT 1) d ON true
   WHERE c.id = p_clinic_id
     AND (app.is_super_admin()
          OR (c.id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'))
$$;

-- For the admin: clinics that are closed until their owner agrees. asked = false: AnAtom's turn.
CREATE FUNCTION app.clinics_waiting()
RETURNS TABLE (clinic_id uuid, asked boolean, since timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT c.id, r.id IS NOT NULL, coalesce(r.asked_at, t.added_at)
    FROM public.clinics c
    LEFT JOIN public.clinics_to_open t ON t.clinic_id = c.id AND t.opened_at IS NULL
    LEFT JOIN public.clinic_agreement_requests r ON r.clinic_id = c.id AND r.closed_at IS NULL
   WHERE (t.clinic_id IS NOT NULL OR r.must_agree_first)
     AND app.admin_level() IN ('super_admin', 'support')
   ORDER BY 3
$$;
ALTER FUNCTION app.clinics_waiting() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.clinics_waiting() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clinics_waiting() TO clinic_app;
