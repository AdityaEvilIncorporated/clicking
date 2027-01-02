-- T-188 · control 0048: a new clinic opens when its first payment has come in, not when its owner has
-- agreed. Zero PHI. Run it before the API that uses it.
--
-- Before: the owner agreed (control 0042, 0044), saw the bill and could use everything without paying.
-- Now the clinic stays closed until a payment is in the ledger (clinic_payments). Only two things
-- write there: app.online_payment_result(), after the API has asked the payment company, and a Super
-- Admin who records money by hand. Opening the payment page, or coming back from it, writes nothing.
--
-- Open without a payment: a deal with a trial that still runs, and a deal that costs nothing.
-- Once open, this rule never closes a clinic again. Later bills work as before.

CREATE TABLE clinics_to_pay (
  clinic_id  uuid PRIMARY KEY REFERENCES clinics (id),
  -- When its owner agreed. NULL: a new clinic that has not agreed yet.
  agreed_at  timestamptz,
  -- When its first payment came in, or when none was needed. NULL with agreed_at: closed.
  opened_at  timestamptz
);
SELECT app.force_rls('public.clinics_to_pay');
GRANT SELECT, INSERT, UPDATE ON clinics_to_pay TO clinic_security;
CREATE POLICY security_all ON clinics_to_pay FOR ALL TO clinic_security USING (true) WITH CHECK (true);

-- Nothing to pay first: a payment that counts is there, a trial runs, or the deal costs nothing (the
-- payment company takes nothing under one rupee).
CREATE FUNCTION app.first_payment_done(p_clinic_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.clinic_payments p
     WHERE p.clinic_id = p_clinic_id AND p.reverses_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.clinic_payments r WHERE r.reverses_id = p.id))
  OR coalesce((
    SELECT s.status = 'trialing' FROM public.clinic_subscriptions s
     WHERE s.clinic_id = p_clinic_id ORDER BY s.created_at DESC, s.id DESC LIMIT 1), false)
  OR coalesce((
    SELECT d.trial_ends_on >= (now() AT TIME ZONE 'Asia/Kolkata')::date
           OR d.amount_paise + d.setup_fee_paise
              + (SELECT coalesce(sum((f.value ->> 'addon_price_paise')::bigint), 0)
                   FROM jsonb_each(d.features) f)
              - CASE WHEN d.discount_ends_on >= d.starts_on THEN d.discount_paise ELSE 0 END < 100
      FROM public.clinic_deals d
     WHERE d.clinic_id = p_clinic_id ORDER BY d.version DESC LIMIT 1), false)
$$;

CREATE FUNCTION app.open_if_paid(p_clinic_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.clinics_to_pay SET opened_at = now()
   WHERE clinic_id = p_clinic_id AND agreed_at IS NOT NULL AND opened_at IS NULL
     AND app.first_payment_done(p_clinic_id)
$$;

CREATE FUNCTION app.trg_open_if_paid() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM app.open_if_paid(NEW.clinic_id);
  RETURN NULL;
END
$$;

-- AnAtom makes a clinic in the admin. Its owner may have an account already and then joins at once:
-- the clinic is new all the same. Nothing is closed before the owner is asked to agree.
CREATE FUNCTION app.new_clinic_pays_first(p_clinic_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT coalesce(app.is_super_admin(), false) THEN
    RAISE EXCEPTION 'only a super admin can do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.clinics_to_pay (clinic_id) VALUES (p_clinic_id) ON CONFLICT DO NOTHING;
END
$$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND p.proname IN (
              'first_payment_done', 'open_if_paid', 'trg_open_if_paid', 'new_clinic_pays_first') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO clinic_security', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app.new_clinic_pays_first(uuid) TO clinic_app;

-- As in control 0044, and: a clinic whose owner has agreed but not paid has no features either.
CREATE OR REPLACE FUNCTION app.clinic_is_stopped(p_clinic_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT 1 FROM public.clinics_to_open t
                  WHERE t.clinic_id = p_clinic_id AND t.opened_at IS NULL)
  OR EXISTS (SELECT 1 FROM public.clinics_to_pay p
              WHERE p.clinic_id = p_clinic_id AND p.agreed_at IS NOT NULL AND p.opened_at IS NULL)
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

-- As in control 0044, and 'payment': the owner has agreed, and the first payment has not come in.
CREATE OR REPLACE FUNCTION app.agreement_state(p_clinic_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN r.must_agree_first THEN 'first'
              WHEN t.clinic_id IS NOT NULL THEN CASE WHEN r.id IS NULL THEN 'price' ELSE 'first' END
              WHEN p.agreed_at IS NOT NULL THEN 'payment'
              WHEN r.id IS NOT NULL AND m.role = 'owner' THEN 'asked' END
    FROM public.clinic_memberships m
    LEFT JOIN public.clinic_agreement_requests r ON r.clinic_id = m.clinic_id AND r.closed_at IS NULL
    LEFT JOIN public.clinics_to_open t ON t.clinic_id = m.clinic_id AND t.opened_at IS NULL
    LEFT JOIN public.clinics_to_pay p ON p.clinic_id = m.clinic_id AND p.opened_at IS NULL
   WHERE m.clinic_id = p_clinic_id AND m.user_id = app.current_user_id() AND m.active
$$;

-- As in control 0044, and: a new clinic must agree first, also when its owner has joined already.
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
  OR EXISTS (
    SELECT 1 FROM public.clinics_to_pay p WHERE p.clinic_id = p_clinic_id AND p.opened_at IS NULL)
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

-- As in control 0044, and: a clinic that had to agree first opens with its first payment.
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
  v_first boolean;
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
   WHERE id = p_request_id AND clinic_id = v_clinic AND closed_at IS NULL
  RETURNING must_agree_first INTO v_first;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO public.clinic_agreements
    (clinic_id, request_id, deal_id, text_version, document, sha256, user_id, email, full_name,
     clinic_address, voice_outside_india, ip_address, browser)
  SELECT v_clinic, p_request_id, p_deal_id, p_text_version, p_document, p_sha256, u.id,
         lower(u.email), btrim(p_full_name), btrim(p_clinic_address), p_voice, p_ip, left(p_browser, 400)
    FROM public.users u WHERE u.id = app.current_user_id()
  RETURNING id INTO v_id;
  UPDATE public.clinics_to_open SET opened_at = now() WHERE clinic_id = v_clinic AND opened_at IS NULL;
  IF v_first THEN
    INSERT INTO public.clinics_to_pay AS p (clinic_id, agreed_at) VALUES (v_clinic, now())
    ON CONFLICT (clinic_id) DO UPDATE SET agreed_at = now() WHERE p.opened_at IS NULL;
    PERFORM app.open_if_paid(v_clinic);
  END IF;
  INSERT INTO public.platform_audit_events (actor_user_id, action, target, metadata)
  VALUES (app.current_user_id(), 'agreement.agreed', 'clinic:' || v_clinic,
          jsonb_build_object('agreement_id', v_id, 'before', NULL,
                             'after', jsonb_build_object('text_version', p_text_version,
                                                         'voice_outside_india', p_voice)));
  RETURN v_id;
END
$$;

-- As in control 0044, and 'to_pay': a new clinic that has not paid yet.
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
    'to_pay', EXISTS (SELECT 1 FROM public.clinics_to_pay p
                       WHERE p.clinic_id = c.id AND p.opened_at IS NULL),
    'has_owner', EXISTS (SELECT 1 FROM public.clinic_memberships m
                          WHERE m.clinic_id = c.id AND m.role = 'owner' AND m.active))
    FROM public.clinics c
    LEFT JOIN LATERAL (SELECT x.* FROM public.clinic_deals x WHERE x.clinic_id = c.id
                        ORDER BY x.version DESC LIMIT 1) d ON true
   WHERE c.id = p_clinic_id
     AND (app.is_super_admin()
          OR (c.id = app.current_clinic_id() AND app.current_clinic_role() = 'owner'))
$$;

-- As in control 0044, and 'paying': agreed, and waiting for the first payment.
DROP FUNCTION app.clinics_waiting();
CREATE FUNCTION app.clinics_waiting()
RETURNS TABLE (clinic_id uuid, asked boolean, since timestamptz, paying boolean)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT c.id, r.id IS NOT NULL, coalesce(r.asked_at, t.added_at, p.agreed_at),
         t.clinic_id IS NULL AND r.must_agree_first IS NOT TRUE
    FROM public.clinics c
    LEFT JOIN public.clinics_to_open t ON t.clinic_id = c.id AND t.opened_at IS NULL
    LEFT JOIN public.clinics_to_pay p ON p.clinic_id = c.id AND p.agreed_at IS NOT NULL AND p.opened_at IS NULL
    LEFT JOIN public.clinic_agreement_requests r ON r.clinic_id = c.id AND r.closed_at IS NULL
   WHERE (t.clinic_id IS NOT NULL OR r.must_agree_first OR p.clinic_id IS NOT NULL)
     AND app.admin_level() IN ('super_admin', 'support')
   ORDER BY 3
$$;
ALTER FUNCTION app.clinics_waiting() OWNER TO clinic_security;
REVOKE ALL ON FUNCTION app.clinics_waiting() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.clinics_waiting() TO clinic_app;

-- Clinics that came in through the gap: new ones that agreed online and never paid. Any payment, a
-- trial or a free deal keeps a clinic open. So does having worked before the agreement: unless it had
-- to agree first, only a clinic that agreed within a week of being made counts as new.
INSERT INTO clinics_to_pay (clinic_id, agreed_at)
SELECT a.clinic_id, max(a.agreed_at)
  FROM clinic_agreements a
  JOIN clinics c ON c.id = a.clinic_id
  JOIN clinic_agreement_requests r ON r.id = a.request_id
 WHERE (r.must_agree_first OR a.agreed_at < c.created_at + interval '7 days')
   AND NOT app.first_payment_done(a.clinic_id)
 GROUP BY a.clinic_id;

-- The features in the patient database follow at once.
CREATE TRIGGER clinics_to_pay_sync AFTER INSERT OR UPDATE OR DELETE ON clinics_to_pay
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_sync_bump();
UPDATE clinics_to_pay SET agreed_at = agreed_at;

CREATE TRIGGER clinic_payments_open AFTER INSERT ON clinic_payments
  FOR EACH ROW WHEN (NEW.reverses_id IS NULL) EXECUTE FUNCTION app.trg_open_if_paid();
-- A trial or a price of nothing, saved while the clinic waits, opens it too.
CREATE TRIGGER clinic_deals_open AFTER INSERT OR UPDATE ON clinic_deals
  FOR EACH ROW EXECUTE FUNCTION app.trg_open_if_paid();
