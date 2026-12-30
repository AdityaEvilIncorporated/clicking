-- T-182 · control 0042: a clinic's owner agrees to the price and terms inside Soma, in place of a
-- printed and signed paper. Zero PHI. Run it before the API that uses it.
--
--   agreement_provider         AnAtom's own details, which every agreement names. Empty at first, and
--                              no clinic can be asked before they are filled in.
--   clinic_agreement_requests  a Super Admin asks a clinic. At most one is open per clinic.
--   clinic_agreements          what an owner agreed to: the whole text they saw, its fingerprint, who
--                              and when. A row never changes, except when its emailed copy is sent.
--
-- Nothing changes for a clinic until it is asked. A clinic that nobody owns yet can't be used until
-- its owner has agreed. One that has an owner already is asked too, but never stopped.

CREATE TABLE agreement_provider (
  id             integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  owner_name     text NOT NULL CHECK (btrim(owner_name) <> '' AND length(owner_name) <= 120),
  address        text NOT NULL CHECK (btrim(address) <> '' AND length(address) <= 400),
  -- Not "phone": a test keeps that word out of this database, where patients have no place.
  contact_number text NOT NULL CHECK (btrim(contact_number) <> '' AND length(contact_number) <= 40),
  email          text NOT NULL CHECK (email LIKE '%_@_%' AND length(email) <= 200),
  courts         text NOT NULL CHECK (btrim(courts) <> '' AND length(courts) <= 120),
  support_hours  text NOT NULL CHECK (btrim(support_hours) <> '' AND length(support_hours) <= 120),
  gstin          text CHECK (gstin ~ '^[0-9A-Z]{15}$'),
  updated_by     uuid NOT NULL REFERENCES users (id),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clinic_agreement_requests (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id                 uuid NOT NULL REFERENCES clinics (id),
  price_fixed_months        integer NOT NULL CHECK (price_fixed_months BETWEEN 1 AND 60),
  -- A registered pharmacist signed details of some medicines, and they are loaded.
  medicine_details_signed   boolean NOT NULL,
  -- Set by the database: nobody owned the clinic when it was asked.
  must_agree_first          boolean NOT NULL,
  asked_by                  uuid NOT NULL REFERENCES users (id),
  asked_at                  timestamptz NOT NULL DEFAULT now(),
  -- Agreed, taken back, or replaced by a newer one.
  closed_at                 timestamptz
);
CREATE UNIQUE INDEX clinic_agreement_requests_open ON clinic_agreement_requests (clinic_id)
  WHERE closed_at IS NULL;

CREATE TABLE clinic_agreements (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id            uuid NOT NULL REFERENCES clinics (id),
  request_id           uuid NOT NULL UNIQUE REFERENCES clinic_agreement_requests (id),
  deal_id              uuid NOT NULL REFERENCES clinic_deals (id),
  text_version         text NOT NULL CHECK (text_version ~ '^[0-9a-z.-]{4,40}$'),
  -- The whole agreement as it was shown, and the SHA-256 of exactly these words.
  document             jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  sha256               text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  user_id              uuid NOT NULL REFERENCES users (id),
  -- The address their sign-in code went to.
  email                text NOT NULL,
  full_name            text NOT NULL CHECK (btrim(full_name) <> '' AND length(full_name) <= 120),
  clinic_address       text NOT NULL CHECK (btrim(clinic_address) <> '' AND length(clinic_address) <= 240),
  -- Voice may be handled by Google outside India. NULL: the clinic has no voice feature, not asked.
  voice_outside_india  boolean,
  ip_address           text CHECK (length(ip_address) <= 64),
  browser              text CHECK (length(browser) <= 400),
  agreed_at            timestamptz NOT NULL DEFAULT now(),
  copy_tried_at        timestamptz,
  copy_tries           integer NOT NULL DEFAULT 0,
  copy_emailed_at      timestamptz
);
CREATE INDEX clinic_agreements_clinic ON clinic_agreements (clinic_id, agreed_at);

SELECT app.force_rls('public.agreement_provider');
SELECT app.force_rls('public.clinic_agreement_requests');
SELECT app.force_rls('public.clinic_agreements');

CREATE FUNCTION app.trg_agreements_keep() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_copy constant text[] := ARRAY['copy_tried_at', 'copy_tries', 'copy_emailed_at'];
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - v_copy = to_jsonb(OLD) - v_copy THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'an agreement is kept as it was agreed' USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER clinic_agreements_keep BEFORE UPDATE OR DELETE ON clinic_agreements
  FOR EACH ROW EXECUTE FUNCTION app.trg_agreements_keep();

-- ───────────── What the text is made from ─────────────

-- For the clinic's owner, and for a Super Admin about any clinic. NULL for anyone else. The deal is
-- the newest one that was saved, also when it starts later. Its private notes are never here.
CREATE FUNCTION app.agreement_facts(p_clinic_id uuid) RETURNS jsonb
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
    'has_owner', EXISTS (SELECT 1 FROM public.clinic_memberships m
                          WHERE m.clinic_id = c.id AND m.role = 'owner' AND m.active))
    FROM public.clinics c
    LEFT JOIN LATERAL (SELECT x.* FROM public.clinic_deals x WHERE x.clinic_id = c.id
                        ORDER BY x.version DESC LIMIT 1) d ON true
   WHERE c.id = p_clinic_id
     AND (app.is_super_admin()
          OR (c.id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'))
$$;

-- What a member meets on opening the clinic. 'first': nobody can work before the owner has agreed.
-- 'asked': the owner is asked and may do it later. NULL: nothing.
CREATE FUNCTION app.agreement_state(p_clinic_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN r.must_agree_first THEN 'first' WHEN m.role = 'owner' THEN 'asked' END
    FROM public.clinic_agreement_requests r
    JOIN public.clinic_memberships m ON m.clinic_id = r.clinic_id
     AND m.user_id = app.current_user_id() AND m.active
   WHERE r.clinic_id = p_clinic_id AND r.closed_at IS NULL
$$;

-- ───────────── Asking ─────────────

-- NULL: AnAtom's details or the clinic's deal are missing.
CREATE FUNCTION app.ask_agreement(p_clinic_id uuid, p_months integer, p_signed boolean) RETURNS uuid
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
  v_first := coalesce(v_first, NOT EXISTS (
    SELECT 1 FROM public.clinic_memberships m
     WHERE m.clinic_id = p_clinic_id AND m.role = 'owner' AND m.active));
  INSERT INTO public.clinic_agreement_requests
    (clinic_id, price_fixed_months, medicine_details_signed, must_agree_first, asked_by)
  VALUES (p_clinic_id, p_months, p_signed, v_first, app.current_user_id())
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

CREATE FUNCTION app.withdraw_agreement(p_clinic_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT app.is_super_admin() THEN
    RAISE EXCEPTION 'only a super admin can do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('agreement:' || p_clinic_id::text, 0));
  UPDATE public.clinic_agreement_requests SET closed_at = now()
   WHERE clinic_id = p_clinic_id AND closed_at IS NULL;
  RETURN FOUND;
END
$$;

-- ───────────── Agreeing ─────────────

-- Who, their email and the time come from the database, never from the caller. NULL: the request or
-- the deal is not the one that was shown any more, so nothing was agreed.
CREATE FUNCTION app.agree_to_agreement(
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
  INSERT INTO public.platform_audit_events (actor_user_id, action, target, metadata)
  VALUES (app.current_user_id(), 'agreement.agreed', 'clinic:' || v_clinic,
          jsonb_build_object('agreement_id', v_id, 'before', NULL,
                             'after', jsonb_build_object('text_version', p_text_version,
                                                         'voice_outside_india', p_voice)));
  RETURN v_id;
END
$$;

-- Counts one emailed copy before it is sent: one a minute and ten in all, because sign-in codes
-- share the email provider's daily limit.
CREATE FUNCTION app.start_agreement_copy(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.clinic_agreements
     SET copy_tried_at = clock_timestamp(), copy_tries = copy_tries + 1
   WHERE id = p_id AND clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'
     AND copy_tries < 10
     AND (copy_tried_at IS NULL OR copy_tried_at < clock_timestamp() - interval '1 minute');
  RETURN FOUND;
END
$$;
CREATE FUNCTION app.agreement_copy_sent(p_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.clinic_agreements SET copy_emailed_at = now()
   WHERE id = p_id AND clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'
$$;

-- ───────────── Voice ─────────────

-- As in control 0031, and: a clinic that agreed online gets paid Google only if its newest agreement
-- allows it. A clinic with a paper agreement has no row here and keeps the owner's tick.
CREATE OR REPLACE FUNCTION app.google_scribe_missing(g public.clinic_google_scribe) RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN NOT g.agreement_in_use THEN 'google_agreement_missing'
    WHEN (SELECT a.voice_outside_india IS NOT TRUE FROM public.clinic_agreements a
           WHERE a.clinic_id = g.clinic_id ORDER BY a.agreed_at DESC LIMIT 1) THEN 'google_agreement_missing'
    WHEN NOT g.consent_in_use THEN 'google_consent_form_missing'
    WHEN NOT g.memory_copy_off THEN 'google_memory_on'
    WHEN NOT app.google_scribe_test_passed(g.clinic_id, g.model_id) THEN 'google_test_missing'
  END
$$;

-- ───────────── Owners and access ─────────────

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND p.proname IN (
              'trg_agreements_keep', 'agreement_facts', 'agreement_state', 'ask_agreement',
              'withdraw_agreement', 'agree_to_agreement', 'start_agreement_copy', 'agreement_copy_sent') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO clinic_security', f);
    IF f::text NOT LIKE '%trg\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO clinic_app', f);
    END IF;
  END LOOP;
END
$$;

GRANT SELECT (name, address) ON clinics TO clinic_security;
GRANT SELECT ON agreement_provider TO clinic_security;
CREATE POLICY security_read ON agreement_provider FOR SELECT TO clinic_security USING (true);
GRANT SELECT, INSERT, UPDATE ON clinic_agreement_requests, clinic_agreements TO clinic_security;
CREATE POLICY security_all ON clinic_agreement_requests FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_all ON clinic_agreements FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_agreed ON platform_audit_events FOR INSERT TO clinic_security
  WITH CHECK (action = 'agreement.agreed');

GRANT SELECT, INSERT, UPDATE ON agreement_provider TO clinic_app;
CREATE POLICY app_super_admin ON agreement_provider FOR ALL TO clinic_app
  USING (app.is_super_admin())
  WITH CHECK (app.is_super_admin() AND updated_by = app.current_user_id());
GRANT SELECT ON clinic_agreement_requests, clinic_agreements TO clinic_app;
CREATE POLICY app_read ON clinic_agreement_requests FOR SELECT TO clinic_app USING (
  (clinic_id = (SELECT app.current_clinic_id()) AND (SELECT app.current_clinic_role()) = 'owner')
  OR (SELECT app.is_super_admin()));
CREATE POLICY app_read ON clinic_agreements FOR SELECT TO clinic_app USING (
  (clinic_id = (SELECT app.current_clinic_id()) AND (SELECT app.current_clinic_role()) = 'owner')
  OR (SELECT app.is_super_admin()));
