-- T-180 · control 0040: clinics pay AnAtom through Razorpay. Zero PHI.
--
--   clinic_online_payments  one row per payment that a clinic started itself (UPI, card). At most
--                           one is open per clinic. The ledger row is written by the function below,
--                           after the API has asked the payment company; never by a person.
--
-- Payments that a person took are recorded by a Super Admin as before (control 0017).

CREATE TABLE clinic_online_payments (
  -- Also the payment's name at the payment company.
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinics (id),
  -- The connection it was made with, as for autopay.
  provider      text NOT NULL CHECK (provider ~ '^[a-z0-9._-]{2,64}$'),
  live          boolean NOT NULL,
  amount_paise  integer NOT NULL CHECK (amount_paise >= 100),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'closed')),
  payment_id    uuid UNIQUE REFERENCES clinic_payments (id),
  created_by    uuid REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'paid') = (payment_id IS NOT NULL))
);
CREATE UNIQUE INDEX clinic_online_payments_open ON clinic_online_payments (clinic_id) WHERE status = 'open';
CREATE INDEX clinic_online_payments_clinic ON clinic_online_payments (clinic_id, created_at);
SELECT app.force_rls('public.clinic_online_payments');

ALTER TABLE clinic_payments DROP CONSTRAINT clinic_payments_method_check;
ALTER TABLE clinic_payments ADD CONSTRAINT clinic_payments_method_check
  CHECK (method IN ('upi', 'bank_transfer', 'cash', 'card', 'autopay', 'online'));
DROP POLICY app_super_add ON clinic_payments;
CREATE POLICY app_super_add ON clinic_payments FOR INSERT TO clinic_app
  WITH CHECK (app.is_super_admin() AND created_by = app.current_user_id()
              AND (method NOT IN ('autopay', 'online') OR reverses_id IS NOT NULL));

-- ───────────── For the clinic's owner ─────────────

-- What decides how much the owner's clinic owes, as JSON. NULL for anyone else.
CREATE FUNCTION app.online_payment_account() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'deals', coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.version DESC)
                         FROM public.clinic_deals d WHERE d.clinic_id = me.id), '[]'::jsonb),
    'subscription', (SELECT jsonb_build_object('status', s.status, 'ends_at', s.ends_at)
                       FROM public.clinic_subscriptions s WHERE s.clinic_id = me.id
                      ORDER BY s.created_at DESC LIMIT 1),
    'payments', coalesce((SELECT jsonb_agg(jsonb_build_object('paid_on', p.paid_on, 'amount_paise', p.amount_paise))
                            FROM public.clinic_payments p
                           WHERE p.clinic_id = me.id AND p.reverses_id IS NULL
                             AND NOT EXISTS (SELECT 1 FROM public.clinic_payments r WHERE r.reverses_id = p.id)), '[]'::jsonb),
    -- Autopay is about to take this, so the clinic is not asked for it a second time.
    'under_way_paise', coalesce((SELECT sum(c.amount_paise) FROM public.clinic_autopay_charges c
                                  WHERE c.clinic_id = me.id AND c.status IN ('planned', 'scheduled')), 0))
    FROM (SELECT app.current_clinic_id() AS id) me
   WHERE app.current_clinic_role() = 'owner'
$$;

-- The clinic's open payment, or a new one. NULL = not the owner, or real money is off.
CREATE FUNCTION app.online_payment_start(p_id uuid, p_amount integer, p_provider text, p_live boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v public.clinic_online_payments;
BEGIN
  IF app.current_clinic_role() IS DISTINCT FROM 'owner'
     OR (p_live AND NOT app.autopay_real_money_on()) THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('online-payment:' || app.current_clinic_id()::text, 0));
  SELECT * INTO v FROM public.clinic_online_payments x
   WHERE x.clinic_id = app.current_clinic_id() AND x.status = 'open';
  IF NOT FOUND THEN
    INSERT INTO public.clinic_online_payments (id, clinic_id, provider, live, amount_paise, created_by)
    VALUES (p_id, app.current_clinic_id(), p_provider, p_live, p_amount, app.current_user_id())
    RETURNING * INTO v;
  END IF;
  RETURN to_jsonb(v);
END
$$;

-- ───────────── For the job and the payment company's messages ─────────────

CREATE FUNCTION app.online_payment_by_id(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT to_jsonb(x) FROM public.clinic_online_payments x WHERE x.id = p_id $$;

CREATE FUNCTION app.online_payments_open() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at), '[]'::jsonb)
    FROM public.clinic_online_payments x WHERE x.status = 'open'
$$;

-- What the payment company says. A payment is written once. Money that came in is always written,
-- also after 'closed', and with the amount that came in: what is missing stays owed.
CREATE FUNCTION app.online_payment_result(
  p_id uuid, p_status text, p_amount integer, p_paid_on date, p_reference text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v public.clinic_online_payments;
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_payment uuid;
BEGIN
  IF p_status NOT IN ('open', 'paid', 'closed') THEN
    RAISE EXCEPTION 'unknown payment status' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v FROM public.clinic_online_payments x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND OR v.status = 'paid' THEN RETURN v.status; END IF;
  IF p_status = 'paid' THEN
    v.amount_paise := coalesce(p_amount, v.amount_paise);
    INSERT INTO public.clinic_payments (clinic_id, amount_paise, paid_on, method, reference, note)
    VALUES (v.clinic_id, v.amount_paise, least(coalesce(p_paid_on, v_today), v_today), 'online',
            left(nullif(btrim(p_reference), ''), 100),
            CASE WHEN NOT v.live THEN 'Practice payment. No money was taken.' END)
    RETURNING id INTO v_payment;
    UPDATE public.clinic_online_payments
       SET status = 'paid', amount_paise = v.amount_paise, payment_id = v_payment, updated_at = now() WHERE id = v.id;
    INSERT INTO public.platform_audit_events (actor_user_id, action, target, metadata)
    VALUES (v.created_by, 'payment.online', 'clinic:' || v.clinic_id,
            jsonb_build_object('after', jsonb_build_object('amount_paise', v.amount_paise),
                               'payment_id', v_payment));
    RETURN 'paid';
  END IF;
  IF p_status = 'closed' AND v.status = 'open' THEN
    UPDATE public.clinic_online_payments SET status = 'closed', updated_at = now() WHERE id = v.id;
    RETURN 'closed';
  END IF;
  RETURN v.status;
END
$$;

-- A Super Admin ticked that UPI Autopay works in the account whose keys are in use. This alone
-- offers UPI beside the card.
CREATE FUNCTION app.autopay_upi_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.autopay_live l, public.provider_configs p
     WHERE l.id = 1 AND p.kind = 'payments' AND p.enabled
       AND l.upi_on_for = coalesce(p.settings ->> 'environment', 'test'))
$$;

-- ───────────── Owners and access ─────────────

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND (p.proname LIKE 'online\_payment%' OR p.proname = 'autopay_upi_on') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO clinic_security', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO clinic_app', f);
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE ON clinic_online_payments TO clinic_security;
CREATE POLICY security_all ON clinic_online_payments FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_online ON clinic_payments FOR INSERT TO clinic_security
  WITH CHECK (method = 'online' AND reverses_id IS NULL);
CREATE POLICY security_online ON platform_audit_events FOR INSERT TO clinic_security
  WITH CHECK (action = 'payment.online');

GRANT SELECT ON clinic_online_payments TO clinic_app;
CREATE POLICY app_read ON clinic_online_payments FOR SELECT TO clinic_app USING (
  (clinic_id = (SELECT app.current_clinic_id()) AND (SELECT app.current_clinic_role()) = 'owner')
  OR (SELECT app.is_super_admin()));
