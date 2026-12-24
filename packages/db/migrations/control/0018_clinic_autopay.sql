-- T-113 · control 0018: autopay. The clinic pays AnAtom through UPI Autopay. Zero PHI.
--
--   clinic_autopays             one row per set of terms. Terms never change after they are made,
--                               except the amount, and only up to the highest one the clinic
--                               approved. Other terms are a new row that needs a new approval; the
--                               old row stays in use until then.
--   clinic_autopay_charges      one charge per clinic and period, ever. This is what stops a second
--                               charge, also when two jobs run at once.
--   clinic_autopay_differences  what the daily check found. Rewritten by every check.
--   autopay_live                a Super Admin's yes to real money, for one saved connection.
--
-- What the payment company reports is written only through the functions below, after the API has
-- asked the payment company itself. No UPI ID, bank detail, phone number or link is stored.

CREATE TABLE clinic_autopays (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id           uuid NOT NULL REFERENCES clinics (id),
  -- The connection it was made with. An approval belongs to one account at one company.
  provider            text NOT NULL CHECK (provider ~ '^[a-z0-9._-]{2,64}$'),
  live                boolean NOT NULL,
  amount_paise        integer NOT NULL CHECK (amount_paise >= 100),
  max_paise           integer NOT NULL,
  billing_period      text NOT NULL CHECK (billing_period IN ('monthly', 'quarterly', 'half_yearly', 'yearly')),
  first_charge_on     date NOT NULL,
  ends_on             date,
  status              text NOT NULL DEFAULT 'awaiting_approval'
                      CHECK (status IN ('awaiting_approval', 'approving', 'active', 'paused', 'ended')),
  paused_by           text CHECK (paused_by IN ('admin', 'clinic')),
  end_reason          text CHECK (end_reason IN ('admin', 'clinic', 'replaced', 'finished')),
  -- Our name for the approval at the payment company. A new try gets a new one.
  mandate_ref         text UNIQUE CHECK (mandate_ref ~ '^soma-[0-9a-f-]{36}$'),
  approved_by         uuid REFERENCES users (id),
  approved_at         timestamptz,
  ended_at            timestamptz,
  -- When the payment company confirmed that the approval is gone.
  provider_closed_at  timestamptz,
  created_by          uuid REFERENCES users (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (max_paise >= amount_paise),
  CHECK (ends_on >= first_charge_on),
  CHECK ((status = 'paused') = (paused_by IS NOT NULL)),
  CHECK ((status = 'ended') = (end_reason IS NOT NULL AND ended_at IS NOT NULL)),
  CHECK (status NOT IN ('active', 'paused') OR (approved_at IS NOT NULL AND mandate_ref IS NOT NULL))
);
-- One in use and one waiting for approval, at most.
CREATE UNIQUE INDEX clinic_autopays_in_use ON clinic_autopays (clinic_id) WHERE status IN ('active', 'paused');
CREATE UNIQUE INDEX clinic_autopays_waiting ON clinic_autopays (clinic_id)
  WHERE status IN ('awaiting_approval', 'approving');

CREATE TABLE clinic_autopay_charges (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinics (id),
  autopay_id    uuid NOT NULL REFERENCES clinic_autopays (id),
  -- The period it pays for: from this day up to, not including, period_to.
  period_from   date NOT NULL,
  period_to     date NOT NULL,
  charge_on     date NOT NULL,
  amount_paise  integer NOT NULL CHECK (amount_paise > 0),
  -- planned: not yet confirmed by the payment company. skipped: nothing was owed.
  status        text NOT NULL CHECK (status IN ('planned', 'scheduled', 'paid', 'failed', 'cancelled', 'skipped')),
  reason        text CHECK (reason ~ '^[a-z_]{2,40}$'),
  payment_id    uuid UNIQUE REFERENCES clinic_payments (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (period_to > period_from),
  CHECK ((status = 'paid') = (payment_id IS NOT NULL))
);
CREATE UNIQUE INDEX clinic_autopay_charges_once ON clinic_autopay_charges (clinic_id, period_from)
  WHERE status <> 'skipped';
CREATE INDEX clinic_autopay_charges_autopay ON clinic_autopay_charges (autopay_id);

CREATE TABLE clinic_autopay_differences (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id           uuid NOT NULL REFERENCES clinics (id),
  autopay_id          uuid NOT NULL REFERENCES clinic_autopays (id),
  charge_id           uuid REFERENCES clinic_autopay_charges (id),
  kind                text NOT NULL CHECK (kind IN
                        ('approval_missing', 'paid_only_there', 'paid_only_here', 'amount_differs', 'unknown_charge')),
  ours_paise          integer,
  theirs_paise        integer,
  found_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE autopay_live (
  id              integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- The version of the saved payment connection that was confirmed. Saving other keys makes a new
  -- version, so the yes no longer counts. NULL = off.
  config_version  integer,
  last_check_on   date,
  updated_by      uuid REFERENCES users (id),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO autopay_live (id) VALUES (1);

SELECT app.force_rls('public.clinic_autopays');
SELECT app.force_rls('public.clinic_autopay_charges');
SELECT app.force_rls('public.clinic_autopay_differences');
SELECT app.force_rls('public.autopay_live');

-- ───────────── Changes to existing tables ─────────────

ALTER TABLE provider_configs DROP CONSTRAINT provider_configs_kind_check;
ALTER TABLE provider_configs ADD CONSTRAINT provider_configs_kind_check
  CHECK (kind IN ('ai', 'storage', 'realtime', 'whatsapp', 'email', 'payments'));

-- 'autopay' is written by the function below; a person can only reverse such a row.
ALTER TABLE clinic_payments DROP CONSTRAINT clinic_payments_method_check;
ALTER TABLE clinic_payments ADD CONSTRAINT clinic_payments_method_check
  CHECK (method IN ('upi', 'bank_transfer', 'cash', 'card', 'autopay'));
DROP POLICY app_super_add ON clinic_payments;
CREATE POLICY app_super_add ON clinic_payments FOR INSERT TO clinic_app
  WITH CHECK (app.is_super_admin() AND created_by = app.current_user_id()
              AND (method <> 'autopay' OR reverses_id IS NOT NULL));

-- ───────────── Rules that hold for every writer ─────────────

CREATE FUNCTION app.trg_autopay_rules() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.status = 'ended' AND NEW.status <> 'ended' THEN
    RAISE EXCEPTION 'an autopay that has ended stays ended' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.clinic_id, NEW.provider, NEW.live, NEW.max_paise, NEW.billing_period, NEW.first_charge_on, NEW.created_at)
       IS DISTINCT FROM
     (OLD.clinic_id, OLD.provider, OLD.live, OLD.max_paise, OLD.billing_period, OLD.first_charge_on, OLD.created_at)
     OR NEW.ends_on IS DISTINCT FROM OLD.ends_on
     OR (NEW.amount_paise <> OLD.amount_paise AND OLD.status NOT IN ('active', 'paused')) THEN
    RAISE EXCEPTION 'these terms need a new approval' USING ERRCODE = 'check_violation';
  END IF;
  -- Only the payment company's answer makes an autopay approved, never a person in the admin.
  IF current_user = 'clinic_app' AND (
       (NEW.status = 'active' AND NOT (OLD.status = 'active' OR (OLD.status = 'paused' AND OLD.paused_by = 'admin')))
       OR (NEW.status = 'approving' AND OLD.status <> 'approving')) THEN
    RAISE EXCEPTION 'only the clinic can approve' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER clinic_autopays_rules BEFORE UPDATE ON clinic_autopays
  FOR EACH ROW EXECUTE FUNCTION app.trg_autopay_rules();

CREATE FUNCTION app.trg_autopay_charge_rules() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_autopay public.clinic_autopays;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.clinic_id, NEW.autopay_id, NEW.period_from, NEW.period_to, NEW.charge_on, NEW.amount_paise)
         IS DISTINCT FROM
       (OLD.clinic_id, OLD.autopay_id, OLD.period_from, OLD.period_to, OLD.charge_on, OLD.amount_paise)
       OR OLD.status IN ('paid', 'skipped') THEN
      RAISE EXCEPTION 'a charge keeps its period and amount' USING ERRCODE = 'check_violation';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  -- One at a time per clinic, so that two overlapping periods cannot be added side by side.
  PERFORM pg_advisory_xact_lock(hashtextextended('autopay:' || NEW.clinic_id::text, 0));
  SELECT * INTO v_autopay FROM public.clinic_autopays a WHERE a.id = NEW.autopay_id;
  IF NOT FOUND OR v_autopay.clinic_id <> NEW.clinic_id OR v_autopay.approved_at IS NULL
     OR v_autopay.status <> 'active'
     OR NEW.amount_paise > v_autopay.max_paise
     OR NEW.period_from < v_autopay.first_charge_on
     OR NEW.charge_on < NEW.period_from OR NEW.charge_on >= NEW.period_to
     OR NEW.charge_on > v_autopay.ends_on THEN
    RAISE EXCEPTION 'this charge is outside what the clinic approved' USING ERRCODE = 'check_violation';
  END IF;
  -- From the start of the day after tomorrow in India: always more than 24 hours for the notice.
  IF NEW.status <> 'skipped' AND NEW.charge_on < (now() AT TIME ZONE 'Asia/Kolkata')::date + 2 THEN
    RAISE EXCEPTION 'too early to give 24 hours of notice' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clinic_autopay_charges c
              WHERE c.clinic_id = NEW.clinic_id
                -- A period that needed nothing does not stand in the way of later terms.
                AND (c.status <> 'skipped' OR c.autopay_id = NEW.autopay_id)
                AND c.period_from < NEW.period_to AND NEW.period_from < c.period_to) THEN
    RAISE EXCEPTION 'this period already has its charge' USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER clinic_autopay_charges_rules BEFORE INSERT OR UPDATE ON clinic_autopay_charges
  FOR EACH ROW EXECUTE FUNCTION app.trg_autopay_charge_rules();

-- ───────────── For the job and the payment company's messages (no signed-in person) ─────────────

CREATE FUNCTION app.autopay_history(p_clinic_id uuid, p_action text, p_before jsonb, p_after jsonb, p_autopay_id uuid)
RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  INSERT INTO public.platform_audit_events (actor_user_id, action, target, metadata)
  VALUES (app.current_user_id(), p_action, 'clinic:' || p_clinic_id,
          jsonb_build_object('before', p_before, 'after', p_after, 'autopay_id', p_autopay_id))
$$;

-- One autopay with everything that decides what to do next, as JSON.
CREATE FUNCTION app.autopay_item(p_autopay_id uuid) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'autopay', to_jsonb(a),
    'charges', coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.period_from)
                           FROM public.clinic_autopay_charges c WHERE c.autopay_id = a.id), '[]'::jsonb),
    -- Every period of the clinic that already has a charge, also from earlier terms.
    'periods', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                  'from', c.period_from, 'to', c.period_to,
                                  'open_paise', CASE WHEN c.status IN ('planned', 'scheduled') THEN c.amount_paise ELSE 0 END))
                           FROM public.clinic_autopay_charges c
                          WHERE c.clinic_id = a.clinic_id AND (c.status <> 'skipped' OR c.autopay_id = a.id)), '[]'::jsonb),
    'deals', coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.version DESC)
                         FROM public.clinic_deals d WHERE d.clinic_id = a.clinic_id), '[]'::jsonb),
    'subscription', (SELECT jsonb_build_object('status', s.status, 'ends_at', s.ends_at)
                       FROM public.clinic_subscriptions s WHERE s.clinic_id = a.clinic_id
                      ORDER BY s.created_at DESC LIMIT 1),
    'payments', coalesce((SELECT jsonb_agg(jsonb_build_object('paid_on', p.paid_on, 'amount_paise', p.amount_paise))
                            FROM public.clinic_payments p
                           WHERE p.clinic_id = a.clinic_id AND p.reverses_id IS NULL
                             AND NOT EXISTS (SELECT 1 FROM public.clinic_payments r WHERE r.reverses_id = p.id)), '[]'::jsonb))
    FROM public.clinic_autopays a WHERE a.id = p_autopay_id
$$;

-- Everything the hourly job needs, in one query.
CREATE FUNCTION app.autopay_work() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'snapshot', app.runtime_integrations_snapshot(),
    'live_version', (SELECT l.config_version FROM public.autopay_live l WHERE l.id = 1),
    'last_check_on', (SELECT l.last_check_on FROM public.autopay_live l WHERE l.id = 1),
    'items', coalesce((SELECT jsonb_agg(app.autopay_item(a.id) ORDER BY a.created_at)
                         FROM public.clinic_autopays a
                        WHERE a.mandate_ref IS NOT NULL
                          AND (a.status <> 'ended' OR a.provider_closed_at IS NULL
                               OR EXISTS (SELECT 1 FROM public.clinic_autopay_charges c
                                           WHERE c.autopay_id = a.id AND c.status IN ('planned', 'scheduled')))), '[]'::jsonb))
$$;

CREATE FUNCTION app.autopay_by_ref(p_ref text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT app.autopay_item(a.id) FROM public.clinic_autopays a WHERE a.mandate_ref = p_ref
$$;

CREATE FUNCTION app.autopay_live_version() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT l.config_version FROM public.autopay_live l WHERE l.id = 1 $$;

-- What the payment company says about an approval: active, paused, ended, or closed (gone, and we
-- had ended it). 'finished' is ours: the end date has passed.
CREATE FUNCTION app.autopay_set_mandate(p_ref text, p_state text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  a public.clinic_autopays;
  v_clinic uuid;
BEGIN
  SELECT x.clinic_id INTO v_clinic FROM public.clinic_autopays x WHERE x.mandate_ref = p_ref;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('autopay:' || v_clinic::text, 0));
  SELECT * INTO a FROM public.clinic_autopays x WHERE x.mandate_ref = p_ref FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF a.status = 'ended' THEN
    IF p_state IN ('closed', 'ended') THEN
      UPDATE public.clinic_autopays SET provider_closed_at = coalesce(provider_closed_at, now()) WHERE id = a.id;
    END IF;
  ELSIF a.status = 'approving' AND p_state IN ('active', 'paused') THEN
    -- The new terms take over from the old ones in the same moment.
    UPDATE public.clinic_autopays SET status = 'ended', paused_by = NULL, end_reason = 'replaced', ended_at = now()
     WHERE clinic_id = a.clinic_id AND status IN ('active', 'paused');
    UPDATE public.clinic_autopays
       SET status = p_state, paused_by = CASE WHEN p_state = 'paused' THEN 'clinic' END, approved_at = now()
     WHERE id = a.id;
    PERFORM app.autopay_history(a.clinic_id, 'autopay.approved', NULL,
      jsonb_build_object('amount_paise', a.amount_paise, 'max_paise', a.max_paise,
                         'billing_period', a.billing_period), a.id);
  ELSIF a.status = 'approving' AND p_state = 'ended' THEN
    -- The clinic said no, or took too long. It can try again.
    UPDATE public.clinic_autopays SET status = 'awaiting_approval', mandate_ref = NULL, approved_by = NULL
     WHERE id = a.id;
  ELSIF a.status = 'active' AND p_state = 'paused' THEN
    UPDATE public.clinic_autopays SET status = 'paused', paused_by = 'clinic' WHERE id = a.id;
    PERFORM app.autopay_history(a.clinic_id, 'autopay.clinic_paused',
      jsonb_build_object('status', 'active'), jsonb_build_object('status', 'paused'), a.id);
  ELSIF a.status = 'paused' AND a.paused_by = 'clinic' AND p_state = 'active' THEN
    UPDATE public.clinic_autopays SET status = 'active', paused_by = NULL WHERE id = a.id;
    PERFORM app.autopay_history(a.clinic_id, 'autopay.clinic_resumed',
      jsonb_build_object('status', 'paused'), jsonb_build_object('status', 'active'), a.id);
  ELSIF a.status IN ('active', 'paused') AND p_state IN ('ended', 'finished') THEN
    UPDATE public.clinic_autopays
       SET status = 'ended', paused_by = NULL, ended_at = now(),
           end_reason = CASE WHEN p_state = 'finished' THEN 'finished' ELSE 'clinic' END,
           provider_closed_at = CASE WHEN p_state = 'ended' THEN now() END
     WHERE id = a.id;
    PERFORM app.autopay_history(a.clinic_id,
      CASE WHEN p_state = 'finished' THEN 'autopay.finished' ELSE 'autopay.clinic_stopped' END,
      jsonb_build_object('status', a.status), jsonb_build_object('status', 'ended'), a.id);
  END IF;
  RETURN (SELECT x.status FROM public.clinic_autopays x WHERE x.id = a.id);
END
$$;

-- Books the one charge of a period. NULL = the period has one, or the autopay is not in use now.
CREATE FUNCTION app.autopay_plan(
  p_autopay_id uuid, p_from date, p_to date, p_charge_on date, p_amount integer, p_skip boolean
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  a public.clinic_autopays;
  v_id uuid;
BEGIN
  -- The clinic's lock before the row's lock, in the same order as everywhere else.
  PERFORM pg_advisory_xact_lock(hashtextextended('autopay:' || x.clinic_id::text, 0))
     FROM public.clinic_autopays x WHERE x.id = p_autopay_id;
  SELECT * INTO a FROM public.clinic_autopays x WHERE x.id = p_autopay_id FOR UPDATE;
  IF NOT FOUND OR a.status <> 'active' OR p_amount > a.amount_paise THEN RETURN NULL; END IF;
  INSERT INTO public.clinic_autopay_charges
    (clinic_id, autopay_id, period_from, period_to, charge_on, amount_paise, status, reason)
  VALUES (a.clinic_id, a.id, p_from, p_to, p_charge_on, p_amount,
          CASE WHEN p_skip THEN 'skipped' ELSE 'planned' END,
          CASE WHEN p_skip THEN 'nothing_owed' END)
  RETURNING id INTO v_id;
  RETURN v_id;
EXCEPTION WHEN unique_violation THEN
  RETURN NULL;
END
$$;

-- What the payment company says about a charge. A payment is written once; repeats and late
-- messages change nothing. Money that was taken is always written, also after 'failed'.
CREATE FUNCTION app.autopay_charge_result(
  p_charge_id uuid, p_status text, p_amount integer, p_paid_on date, p_reference text, p_reason text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  c public.clinic_autopay_charges;
  v_live boolean;
  v_payment uuid;
BEGIN
  IF p_status NOT IN ('scheduled', 'paid', 'failed', 'cancelled') THEN
    RAISE EXCEPTION 'unknown charge status' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO c FROM public.clinic_autopay_charges x WHERE x.id = p_charge_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF c.status IN ('paid', 'skipped') THEN RETURN c.status; END IF;

  IF p_status = 'paid' THEN
    IF p_amount IS DISTINCT FROM c.amount_paise THEN RETURN 'amount_differs'; END IF;
    SELECT a.live INTO v_live FROM public.clinic_autopays a WHERE a.id = c.autopay_id;
    INSERT INTO public.clinic_payments (clinic_id, amount_paise, paid_on, method, reference, note)
    VALUES (c.clinic_id, c.amount_paise,
            least(coalesce(p_paid_on, c.charge_on), (now() AT TIME ZONE 'Asia/Kolkata')::date),
            'autopay', left(nullif(btrim(p_reference), ''), 100),
            CASE WHEN NOT v_live THEN 'Practice charge. No money was taken.' END)
    RETURNING id INTO v_payment;
    UPDATE public.clinic_autopay_charges SET status = 'paid', reason = NULL, payment_id = v_payment WHERE id = c.id;
    PERFORM app.autopay_history(c.clinic_id, 'autopay.charged', NULL,
      jsonb_build_object('amount_paise', c.amount_paise, 'period_from', c.period_from), c.autopay_id);
  ELSIF p_status = 'scheduled' THEN
    IF c.status = 'planned' THEN
      UPDATE public.clinic_autopay_charges SET status = 'scheduled' WHERE id = c.id;
    END IF;
  ELSIF c.status IN ('planned', 'scheduled') THEN
    UPDATE public.clinic_autopay_charges SET status = p_status, reason = p_reason WHERE id = c.id;
    PERFORM app.autopay_history(c.clinic_id,
      CASE WHEN p_status = 'failed' THEN 'autopay.charge_failed' ELSE 'autopay.charge_cancelled' END, NULL,
      jsonb_build_object('amount_paise', c.amount_paise, 'period_from', c.period_from, 'reason', p_reason), c.autopay_id);
  END IF;
  RETURN (SELECT x.status FROM public.clinic_autopay_charges x WHERE x.id = c.id);
END
$$;

-- True for one caller a day (India): that one runs the daily check.
CREATE FUNCTION app.autopay_start_check() RETURNS boolean
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH won AS (
    UPDATE public.autopay_live SET last_check_on = (now() AT TIME ZONE 'Asia/Kolkata')::date
     WHERE id = 1 AND last_check_on IS DISTINCT FROM (now() AT TIME ZONE 'Asia/Kolkata')::date
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM won)
$$;

CREATE FUNCTION app.autopay_save_check(p_autopay_id uuid, p_found jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  DELETE FROM public.clinic_autopay_differences WHERE autopay_id = p_autopay_id;
  INSERT INTO public.clinic_autopay_differences (clinic_id, autopay_id, charge_id, kind, ours_paise, theirs_paise)
  SELECT a.clinic_id, a.id, f.charge_id, f.kind, f.ours_paise, f.theirs_paise
    FROM public.clinic_autopays a,
         jsonb_to_recordset(p_found) AS f(charge_id uuid, kind text, ours_paise integer, theirs_paise integer)
   WHERE a.id = p_autopay_id;
$$;

-- ───────────── For the clinic's owner ─────────────

-- The owner asks to approve these terms. Returns the name of the approval to use at the payment
-- company: the running one if there is one, else p_ref. NULL = not theirs, or not waiting.
CREATE FUNCTION app.autopay_start_approval(p_autopay_id uuid, p_ref text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  a public.clinic_autopays;
BEGIN
  IF app.current_clinic_role() IS DISTINCT FROM 'owner' THEN RETURN NULL; END IF;
  SELECT * INTO a FROM public.clinic_autopays x
   WHERE x.id = p_autopay_id AND x.clinic_id = app.current_clinic_id() FOR UPDATE;
  IF NOT FOUND OR a.status NOT IN ('awaiting_approval', 'approving') THEN RETURN NULL; END IF;
  IF a.status = 'approving' THEN RETURN a.mandate_ref; END IF;
  UPDATE public.clinic_autopays
     SET status = 'approving', mandate_ref = p_ref, approved_by = app.current_user_id() WHERE id = a.id;
  RETURN p_ref;
END
$$;

-- The owner stops autopay: what is in use and what is waiting. Returns the approvals to end.
CREATE FUNCTION app.autopay_stop() RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  a public.clinic_autopays;
  v_refs text[] := '{}';
BEGIN
  IF app.current_clinic_role() IS DISTINCT FROM 'owner' THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('autopay:' || app.current_clinic_id()::text, 0));
  FOR a IN SELECT * FROM public.clinic_autopays x
            WHERE x.clinic_id = app.current_clinic_id() AND x.status <> 'ended' FOR UPDATE LOOP
    UPDATE public.clinic_autopays
       SET status = 'ended', paused_by = NULL, end_reason = 'clinic', ended_at = now() WHERE id = a.id;
    IF a.mandate_ref IS NOT NULL THEN v_refs := v_refs || a.mandate_ref; END IF;
    PERFORM app.autopay_history(a.clinic_id, 'autopay.clinic_stopped',
      jsonb_build_object('status', a.status), jsonb_build_object('status', 'ended'), a.id);
  END LOOP;
  RETURN v_refs;
END
$$;

-- ───────────── Owners and access ─────────────

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND (p.proname LIKE 'autopay\_%' OR p.proname LIKE 'trg\_autopay\_%') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF f::text NOT LIKE 'app.trg_%' THEN
      EXECUTE format('ALTER FUNCTION %s OWNER TO clinic_security', f);
    END IF;
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app.autopay_work(), app.autopay_by_ref(text), app.autopay_live_version(),
  app.autopay_set_mandate(text, text), app.autopay_plan(uuid, date, date, date, integer, boolean),
  app.autopay_charge_result(uuid, text, integer, date, text, text), app.autopay_start_check(),
  app.autopay_save_check(uuid, jsonb), app.autopay_start_approval(uuid, text), app.autopay_stop()
  TO clinic_app;

GRANT SELECT, UPDATE ON clinic_autopays, autopay_live TO clinic_security;
GRANT SELECT, INSERT, UPDATE ON clinic_autopay_charges TO clinic_security;
GRANT SELECT, INSERT, DELETE ON clinic_autopay_differences TO clinic_security;
GRANT SELECT, INSERT ON clinic_payments TO clinic_security;
GRANT INSERT ON platform_audit_events TO clinic_security;
CREATE POLICY security_all ON clinic_autopays FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_all ON autopay_live FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_all ON clinic_autopay_charges FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_all ON clinic_autopay_differences FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_read ON clinic_payments FOR SELECT TO clinic_security USING (true);
CREATE POLICY security_autopay ON clinic_payments FOR INSERT TO clinic_security
  WITH CHECK (method = 'autopay' AND reverses_id IS NULL);
CREATE POLICY security_autopay ON platform_audit_events FOR INSERT TO clinic_security
  WITH CHECK (action LIKE 'autopay.%');

-- The clinic's owner reads their own; a Super Admin reads all, adds terms, and may lower or raise
-- the amount, pause, resume and end. Nobody adds, changes or deletes a charge by hand.
GRANT SELECT, INSERT ON clinic_autopays TO clinic_app;
GRANT UPDATE (amount_paise, status, paused_by, end_reason, ended_at) ON clinic_autopays TO clinic_app;
CREATE POLICY app_read ON clinic_autopays FOR SELECT TO clinic_app USING (
  (clinic_id = (SELECT app.current_clinic_id()) AND (SELECT app.current_clinic_role()) = 'owner')
  OR (SELECT app.is_super_admin()));
CREATE POLICY app_super_add ON clinic_autopays FOR INSERT TO clinic_app
  WITH CHECK (app.is_super_admin() AND created_by = app.current_user_id()
              AND status = 'awaiting_approval' AND mandate_ref IS NULL AND approved_at IS NULL);
CREATE POLICY app_super_change ON clinic_autopays FOR UPDATE TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin());
GRANT SELECT ON clinic_autopay_charges TO clinic_app;
CREATE POLICY app_read ON clinic_autopay_charges FOR SELECT TO clinic_app USING (
  (clinic_id = (SELECT app.current_clinic_id()) AND (SELECT app.current_clinic_role()) = 'owner')
  OR (SELECT app.is_super_admin()));
GRANT SELECT ON clinic_autopay_differences TO clinic_app;
CREATE POLICY app_super_read ON clinic_autopay_differences FOR SELECT TO clinic_app USING (app.is_super_admin());
GRANT SELECT ON autopay_live TO clinic_app;
GRANT UPDATE (config_version, updated_by, updated_at) ON autopay_live TO clinic_app;
CREATE POLICY app_super_read ON autopay_live FOR SELECT TO clinic_app USING (app.is_super_admin());
CREATE POLICY app_super_change ON autopay_live FOR UPDATE TO clinic_app
  USING (app.is_super_admin()) WITH CHECK (app.is_super_admin() AND updated_by = app.current_user_id());
