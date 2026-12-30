-- T-183 · control 0043: a clinic gets a bill for every payment it makes. Zero PHI.
--
--   clinic_bills          one row per payment in the ledger, made in the same moment as the payment,
--                         however it came in: recorded by hand, paid online or taken by autopay.
--                         Numbers run without a gap in each financial year. The clinic's and AnAtom's
--                         details are kept as they were. Practice payments get no bill.
--   clinic_bill_numbers   the last number of each year.
--
-- A bill is never deleted and its number never used again. When its payment is reversed the bill
-- reads "cancelled", and a clinic that already had it by email is told.
--
-- A job sends the emails (one a minute at most per bill). Payments from before this migration get a
-- bill to download, and no email.

CREATE TABLE clinic_bill_numbers (
  year  text PRIMARY KEY CHECK (year ~ '^\d{2}-\d{2}$'),
  last  integer NOT NULL CHECK (last > 0)
);

CREATE TABLE clinic_bills (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinics (id),
  payment_id      uuid NOT NULL UNIQUE REFERENCES clinic_payments (id),
  number          text NOT NULL UNIQUE CHECK (length(number) <= 16),
  issued_on       date NOT NULL,
  clinic_name     text NOT NULL,
  clinic_address  text,
  -- AnAtom's details. NULL until a Super Admin has filled them in, and no email goes out before.
  seller          jsonb CHECK (jsonb_typeof(seller) = 'object'),
  -- The email that still has to go out. NULL = none.
  mail            text CHECK (mail IN ('bill', 'cancelled')),
  mail_tries      integer NOT NULL DEFAULT 0,
  mail_tried_at   timestamptz,
  -- When the bill, or word that it is cancelled, last went out.
  mailed_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clinic_bills_clinic ON clinic_bills (clinic_id);
CREATE INDEX clinic_bills_mail ON clinic_bills (created_at) WHERE mail IS NOT NULL;

SELECT app.force_rls('public.clinic_bill_numbers');
SELECT app.force_rls('public.clinic_bills');

-- ───────────── Making a bill ─────────────

CREATE FUNCTION app.bill_seller() RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object('owner_name', p.owner_name, 'address', p.address, 'email', p.email,
                            'contact_number', p.contact_number, 'gstin', p.gstin)
    FROM public.agreement_provider p
$$;

CREATE FUNCTION app.make_clinic_bill(p public.clinic_payments, p_mail text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  -- April to March.
  v_from integer := extract(year FROM v_today - interval '3 months')::integer;
  v_year text := right(v_from::text, 2) || '-' || right((v_from + 1)::text, 2);
  v_serial integer;
BEGIN
  -- Only the database's own functions write these two methods, and only they write these words.
  IF p.reverses_id IS NOT NULL OR (p.method IN ('online', 'autopay') AND p.note IN (
       'Practice payment. No money was taken.', 'Practice charge. No money was taken.')) THEN
    RETURN;
  END IF;
  -- The row stays locked until the payment is saved, so no number is lost or given twice.
  INSERT INTO public.clinic_bill_numbers AS n (year, last) VALUES (v_year, 1)
  ON CONFLICT (year) DO UPDATE SET last = n.last + 1
  RETURNING last INTO v_serial;
  INSERT INTO public.clinic_bills
    (clinic_id, payment_id, number, issued_on, clinic_name, clinic_address, seller, mail)
  SELECT p.clinic_id, p.id, 'SOMA/' || v_year || '/' || lpad(v_serial::text, greatest(4, length(v_serial::text)), '0'),
         v_today, c.name, c.address, app.bill_seller(), p_mail
    FROM public.clinics c WHERE c.id = p.clinic_id;
END
$$;

CREATE FUNCTION app.trg_clinic_bill() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.reverses_id IS NULL THEN
    PERFORM app.make_clinic_bill(NEW, 'bill');
  ELSE
    -- Never emailed: then there is nothing to take back.
    UPDATE public.clinic_bills
       SET mail = CASE WHEN mailed_at IS NOT NULL THEN 'cancelled' END, mail_tries = 0, mail_tried_at = NULL
     WHERE payment_id = NEW.reverses_id;
  END IF;
  RETURN NULL;
END
$$;

-- AnAtom's details came later than the first payments: their bills get them now.
CREATE FUNCTION app.trg_bill_seller() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.clinic_bills SET seller = app.bill_seller() WHERE seller IS NULL;
  RETURN NULL;
END
$$;

-- ───────────── Reading ─────────────

CREATE FUNCTION app.bill_json(b public.clinic_bills) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'id', b.id, 'payment_id', b.payment_id, 'number', b.number, 'issued_on', b.issued_on,
    'clinic_name', b.clinic_name, 'clinic_address', b.clinic_address, 'seller', b.seller,
    'amount_paise', p.amount_paise, 'paid_on', p.paid_on, 'method', p.method, 'reference', p.reference,
    -- The days that autopay charged for. The last day is part of them.
    'period_from', c.period_from, 'period_to', c.period_to - 1,
    'cancelled_on', (r.created_at AT TIME ZONE 'Asia/Kolkata')::date,
    'mail', b.mail, 'mail_tries', b.mail_tries, 'mailed_at', b.mailed_at)
    FROM public.clinic_payments p
    LEFT JOIN public.clinic_payments r ON r.reverses_id = p.id
    LEFT JOIN public.clinic_autopay_charges c ON c.payment_id = p.id
   WHERE p.id = b.payment_id
$$;

-- For the clinic's owner, and for a Super Admin about any clinic. NULL for anyone else. Newest first.
CREATE FUNCTION app.clinic_bill_list(p_clinic_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce((SELECT jsonb_agg(app.bill_json(b) ORDER BY b.issued_on DESC, b.number DESC)
                     FROM public.clinic_bills b WHERE b.clinic_id = p_clinic_id), '[]'::jsonb)
   WHERE app.is_super_admin()
      OR (p_clinic_id = app.current_clinic_id() AND app.current_clinic_role() = 'owner')
$$;

-- ───────────── Emails ─────────────

-- Whether one is due now: 10 minutes, an hour, 6 hours and a day after a failed try, then no more.
CREATE FUNCTION app.bill_mail_due(b public.clinic_bills) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT b.mail IS NOT NULL AND b.seller IS NOT NULL AND b.mail_tries < 5
     AND (b.mail_tried_at IS NULL OR b.mail_tried_at < now()
            - (ARRAY['10 minutes', '1 hour', '6 hours', '1 day'])[greatest(b.mail_tries, 1)]::interval)
     AND EXISTS (SELECT 1 FROM public.clinic_memberships m
                  WHERE m.clinic_id = b.clinic_id AND m.role = 'owner' AND m.active)
$$;

-- For the job: how emails are sent, if there is one to send. NULL = nothing to do.
CREATE FUNCTION app.bill_mail_work() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT app.runtime_integrations_snapshot()
   WHERE EXISTS (SELECT 1 FROM public.clinic_bills b WHERE b.mail IS NOT NULL AND app.bill_mail_due(b))
$$;

-- Counts a try before it is made, so that two jobs never send the same one. A few at a time,
-- because sign-in codes share the email provider's daily limit.
CREATE FUNCTION app.bill_mail_take() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH due AS (
    SELECT b.id FROM public.clinic_bills b
     WHERE b.mail IS NOT NULL AND app.bill_mail_due(b)
     ORDER BY b.created_at LIMIT 5 FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE public.clinic_bills b SET mail_tries = b.mail_tries + 1, mail_tried_at = now()
      FROM due WHERE b.id = due.id RETURNING b.*
  )
  SELECT coalesce(jsonb_agg(app.bill_json(t) || jsonb_build_object('to', (
           SELECT jsonb_agg(u.email ORDER BY u.email) FROM public.clinic_memberships m
             JOIN public.users u ON u.id = m.user_id
            WHERE m.clinic_id = t.clinic_id AND m.role = 'owner' AND m.active))), '[]'::jsonb)
    FROM taken t
$$;

CREATE FUNCTION app.bill_mail_sent(p_id uuid, p_mail text) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  UPDATE public.clinic_bills b
     SET mailed_at = now(),
         -- Reversed while the bill was on its way: now the clinic has to be told.
         mail = CASE WHEN p_mail = 'bill' AND EXISTS (
                       SELECT 1 FROM public.clinic_payments r WHERE r.reverses_id = b.payment_id) THEN 'cancelled' END,
         mail_tries = 0, mail_tried_at = NULL
   WHERE b.id = p_id
$$;

-- A Super Admin sends it once more. FALSE: there is no such bill, or one is on its way already.
CREATE FUNCTION app.bill_mail_again(p_payment_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT app.is_super_admin() THEN
    RAISE EXCEPTION 'only a super admin can do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE public.clinic_bills b
     SET mail = CASE WHEN EXISTS (SELECT 1 FROM public.clinic_payments r WHERE r.reverses_id = b.payment_id)
                     THEN 'cancelled' ELSE 'bill' END,
         mail_tries = 0, mail_tried_at = NULL
   WHERE b.payment_id = p_payment_id
     AND (b.mail IS NULL OR b.mail_tries > 0)
     AND greatest(b.mail_tried_at, b.mailed_at, '-infinity') < now() - interval '1 minute';
  RETURN FOUND;
END
$$;

-- ───────────── Payments from before ─────────────

DO $$
DECLARE p public.clinic_payments;
BEGIN
  FOR p IN SELECT x.* FROM public.clinic_payments x
            WHERE NOT EXISTS (SELECT 1 FROM public.clinic_payments r WHERE r.reverses_id = x.id)
            ORDER BY x.created_at, x.id LOOP
    PERFORM app.make_clinic_bill(p, NULL);
  END LOOP;
END
$$;

CREATE TRIGGER clinic_payments_bill AFTER INSERT ON clinic_payments
  FOR EACH ROW EXECUTE FUNCTION app.trg_clinic_bill();
CREATE TRIGGER agreement_provider_bills AFTER INSERT ON agreement_provider
  FOR EACH ROW EXECUTE FUNCTION app.trg_bill_seller();

-- ───────────── Owners and access ─────────────

DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND p.proname IN (
              'bill_seller', 'make_clinic_bill', 'trg_clinic_bill', 'trg_bill_seller', 'bill_json',
              'clinic_bill_list', 'bill_mail_due', 'bill_mail_work', 'bill_mail_take', 'bill_mail_sent',
              'bill_mail_again') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO clinic_security', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION app.clinic_bill_list(uuid), app.bill_mail_work(), app.bill_mail_take(),
  app.bill_mail_sent(uuid, text), app.bill_mail_again(uuid) TO clinic_app;

GRANT SELECT, INSERT, UPDATE ON clinic_bills, clinic_bill_numbers TO clinic_security;
CREATE POLICY security_all ON clinic_bills FOR ALL TO clinic_security USING (true) WITH CHECK (true);
CREATE POLICY security_all ON clinic_bill_numbers FOR ALL TO clinic_security USING (true) WITH CHECK (true);
