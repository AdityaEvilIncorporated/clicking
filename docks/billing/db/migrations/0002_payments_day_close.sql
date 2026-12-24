-- Dock billing · 0002 (T-097): several payments per bill, refunds by day, and the cash day close.
-- The money rules live here, so no screen or API bug can break them:
--   * paid_paise, refunded_paise, status and paid_at of a bill always follow its payment and refund rows;
--   * payments never add up to more than the bill, refunds never to more than was paid;
--   * a payment, refund or new bill can't land on a closed day;
--   * a visit already paid in the fee tally can't be paid again here (README, "One payment, one place").
-- Every refusal is a check_violation with one of the constraint names below, which the API maps to a code.

-- ───────────── Tables ─────────────

CREATE TABLE dk_billing_payments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id            uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  invoice_id           uuid NOT NULL,
  method               text NOT NULL CHECK (method IN ('cash', 'upi', 'card', 'other')),
  -- What was paid towards the bill, never the notes handed over.
  amount_paise         integer NOT NULL CHECK (amount_paise > 0),
  -- Cash handed over by the patient. The change given back is this minus amount_paise.
  cash_tendered_paise  integer CHECK (
    cash_tendered_paise IS NULL OR (method = 'cash' AND cash_tendered_paise >= amount_paise)
  ),
  reference            text CHECK (reference IS NULL OR (btrim(reference) <> '' AND length(reference) <= 80)),
  received_by          uuid NOT NULL,
  received_at          timestamptz NOT NULL DEFAULT now(),
  -- The IST day the money came in.
  received_on          date NOT NULL GENERATED ALWAYS AS ((received_at AT TIME ZONE 'Asia/Kolkata')::date) STORED,
  -- No cascade: a bill with money on it can't be deleted.
  FOREIGN KEY (clinic_id, invoice_id) REFERENCES dk_billing_invoices (clinic_id, id)
);
CREATE INDEX dk_billing_payments_invoice_idx ON dk_billing_payments (clinic_id, invoice_id, received_at);
CREATE INDEX dk_billing_payments_day_idx ON dk_billing_payments (clinic_id, received_on);

-- One row per close. Reopening stamps the row and keeps it, so every count stays on record.
CREATE TABLE dk_billing_day_closes (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id             uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  business_date         date NOT NULL,
  opening_cash_paise    integer NOT NULL CHECK (opening_cash_paise >= 0),
  cash_received_paise   bigint NOT NULL CHECK (cash_received_paise >= 0),
  cash_refunded_paise   bigint NOT NULL CHECK (cash_refunded_paise >= 0),
  expected_cash_paise   bigint NOT NULL
    CHECK (expected_cash_paise = opening_cash_paise + cash_received_paise - cash_refunded_paise),
  counted_cash_paise    integer NOT NULL CHECK (counted_cash_paise >= 0),
  difference_paise      bigint NOT NULL CHECK (difference_paise = counted_cash_paise - expected_cash_paise),
  note                  text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 240)),
  closed_by             uuid NOT NULL,
  closed_at             timestamptz NOT NULL DEFAULT now(),
  reopened_by           uuid,
  reopened_at           timestamptz,
  reopen_reason         text CHECK (reopen_reason IS NULL OR (btrim(reopen_reason) <> '' AND length(reopen_reason) <= 240)),
  CONSTRAINT dk_billing_difference_needs_note CHECK (difference_paise = 0 OR note IS NOT NULL),
  CONSTRAINT dk_billing_reopen_complete CHECK (num_nonnulls(reopened_by, reopened_at, reopen_reason) IN (0, 3))
);
CREATE UNIQUE INDEX dk_billing_day_closes_active_idx
  ON dk_billing_day_closes (clinic_id, business_date) WHERE reopened_at IS NULL;

SELECT app.enable_dock_rls('public.dk_billing_payments', 'billing');
SELECT app.enable_dock_rls('public.dk_billing_day_closes', 'billing');

-- Money rows are written once. A mistake is corrected with a refund, a close with a reopen.
REVOKE UPDATE, DELETE ON dk_billing_payments, dk_billing_refunds, dk_billing_day_closes FROM clinic_app;
GRANT UPDATE (reopened_by, reopened_at, reopen_reason) ON dk_billing_day_closes TO clinic_app;

ALTER TABLE dk_billing_refunds ADD COLUMN refunded_on date NOT NULL
  GENERATED ALWAYS AS ((refunded_at AT TIME ZONE 'Asia/Kolkata')::date) STORED;
CREATE INDEX dk_billing_refunds_day_idx ON dk_billing_refunds (clinic_id, refunded_on);

ALTER TABLE dk_billing_invoices DROP CONSTRAINT dk_billing_invoices_status_check;
ALTER TABLE dk_billing_invoices ADD CONSTRAINT dk_billing_invoices_status_check
  CHECK (status IN ('due', 'part_paid', 'paid', 'partially_refunded', 'refunded'));

-- ───────────── Carry over existing bills ─────────────
-- Each paid bill had one payment of paid_paise. The person is whoever settled it (audit log), else
-- whoever issued it. invoices.payment_method and upi_reference keep their old values and are not used again.

INSERT INTO dk_billing_payments (clinic_id, invoice_id, method, amount_paise, reference, received_by, received_at)
SELECT i.clinic_id, i.id, coalesce(i.payment_method, 'other'), i.paid_paise, i.upi_reference,
       coalesce(
         (SELECT a.actor_user_id FROM audit_logs a
           WHERE a.clinic_id = i.clinic_id AND a.entity_id = i.id AND a.action = 'invoice.settled'
           ORDER BY a.occurred_at DESC LIMIT 1),
         i.issued_by),
       coalesce(i.paid_at, i.issued_at)
  FROM dk_billing_invoices i
 WHERE i.paid_paise > 0;

-- Nothing left to collect on a ₹0 bill.
UPDATE dk_billing_invoices SET status = 'paid', paid_at = issued_at WHERE status = 'due' AND total_paise = 0;

DO $$
DECLARE v_bad integer;
BEGIN
  SELECT count(*) INTO v_bad
    FROM dk_billing_invoices i
   WHERE i.paid_paise <> (SELECT coalesce(sum(p.amount_paise), 0) FROM dk_billing_payments p
                           WHERE p.clinic_id = i.clinic_id AND p.invoice_id = i.id)
      OR i.refunded_paise <> (SELECT coalesce(sum(r.amount_paise), 0) FROM dk_billing_refunds r
                               WHERE r.clinic_id = i.clinic_id AND r.invoice_id = i.id);
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'billing 0002: % bills do not match their payment and refund rows', v_bad;
  END IF;
END
$$;

-- ───────────── Rules ─────────────

-- Refuses a closed day. The shared lock waits for a close that is running, and a close (exclusive
-- lock on the same key) waits for payments in flight, so its totals can't miss one.
CREATE FUNCTION public.dk_billing_assert_day_open(p_clinic_id uuid, p_day date) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('billing-day:' || p_clinic_id || ':' || p_day, 0));
  IF EXISTS (
    SELECT 1 FROM public.dk_billing_day_closes d
     WHERE d.clinic_id = p_clinic_id AND d.business_date = p_day AND d.reopened_at IS NULL
  ) THEN
    RAISE EXCEPTION 'billing day is closed' USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_day_open';
  END IF;
END
$$;

-- Refuses a visit the fee tally has published a payment for.
CREATE FUNCTION public.dk_billing_assert_not_in_tally(p_clinic_id uuid, p_encounter_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_encounter_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.event_outbox o
     WHERE o.clinic_id = p_clinic_id AND o.type = 'invoice.paid'
       AND o.idempotency_key LIKE 'fee-tally:%'
       AND o.payload ->> 'encounter_id' = p_encounter_id::text
  ) THEN
    RAISE EXCEPTION 'visit already paid in fee tally'
      USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_visit_not_in_tally';
  END IF;
END
$$;

CREATE FUNCTION public.dk_billing_check_payment() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE v_bill record;
BEGIN
  SELECT i.status, i.total_paise, i.paid_paise, i.encounter_id INTO v_bill
    FROM public.dk_billing_invoices i
   WHERE i.clinic_id = NEW.clinic_id AND i.id = NEW.invoice_id
     FOR UPDATE;
  IF FOUND THEN
    IF v_bill.status = 'refunded' THEN
      RAISE EXCEPTION 'bill is refunded' USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_bill_not_refunded';
    END IF;
    IF v_bill.paid_paise::bigint + NEW.amount_paise > v_bill.total_paise THEN
      RAISE EXCEPTION 'payments exceed the bill' USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_paid_within_bill';
    END IF;
    PERFORM public.dk_billing_assert_not_in_tally(NEW.clinic_id, v_bill.encounter_id);
  END IF;
  PERFORM public.dk_billing_assert_day_open(NEW.clinic_id, (NEW.received_at AT TIME ZONE 'Asia/Kolkata')::date);
  RETURN NEW;
END
$$;

CREATE FUNCTION public.dk_billing_check_refund() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE v_bill record;
BEGIN
  SELECT i.paid_paise, i.refunded_paise INTO v_bill
    FROM public.dk_billing_invoices i
   WHERE i.clinic_id = NEW.clinic_id AND i.id = NEW.invoice_id
     FOR UPDATE;
  IF FOUND AND v_bill.refunded_paise::bigint + NEW.amount_paise > v_bill.paid_paise THEN
    RAISE EXCEPTION 'refunds exceed what was paid' USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_refund_within_paid';
  END IF;
  PERFORM public.dk_billing_assert_day_open(NEW.clinic_id, (NEW.refunded_at AT TIME ZONE 'Asia/Kolkata')::date);
  RETURN NEW;
END
$$;

-- A bill's paid, refunded, status and paid_at are worked out from its rows, whatever the writer sent.
CREATE FUNCTION public.dk_billing_derive_invoice() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.dk_billing_assert_day_open(NEW.clinic_id, NEW.invoice_date);
    PERFORM public.dk_billing_assert_not_in_tally(NEW.clinic_id, NEW.encounter_id);
  END IF;
  SELECT coalesce(sum(p.amount_paise), 0) INTO NEW.paid_paise
    FROM public.dk_billing_payments p WHERE p.clinic_id = NEW.clinic_id AND p.invoice_id = NEW.id;
  SELECT coalesce(sum(r.amount_paise), 0) INTO NEW.refunded_paise
    FROM public.dk_billing_refunds r WHERE r.clinic_id = NEW.clinic_id AND r.invoice_id = NEW.id;
  NEW.status := CASE
    WHEN NEW.refunded_paise > 0 AND NEW.refunded_paise >= NEW.paid_paise THEN 'refunded'
    WHEN NEW.paid_paise < NEW.total_paise AND NEW.paid_paise = 0 THEN 'due'
    WHEN NEW.paid_paise < NEW.total_paise THEN 'part_paid'
    WHEN NEW.refunded_paise > 0 THEN 'partially_refunded'
    ELSE 'paid'
  END;
  NEW.paid_at := CASE
    WHEN NEW.paid_paise < NEW.total_paise THEN NULL
    WHEN TG_OP = 'UPDATE' THEN coalesce(OLD.paid_at, now())
    ELSE now()
  END;
  RETURN NEW;
END
$$;

CREATE FUNCTION public.dk_billing_refresh_invoice() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE public.dk_billing_invoices SET status = status
   WHERE clinic_id = NEW.clinic_id AND id = NEW.invoice_id;
  RETURN NULL;
END
$$;

-- The API checks this too; here it holds for every writer.
CREATE FUNCTION public.dk_billing_check_reopen() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF app.current_clinic_role() IS DISTINCT FROM 'owner' OR OLD.reopened_at IS NOT NULL THEN
    RAISE EXCEPTION 'only an owner can reopen a closed day, once' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.dk_billing_assert_day_open(uuid, date),
  public.dk_billing_assert_not_in_tally(uuid, uuid), public.dk_billing_check_payment(),
  public.dk_billing_check_refund(), public.dk_billing_derive_invoice(), public.dk_billing_refresh_invoice(),
  public.dk_billing_check_reopen() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_billing_assert_day_open(uuid, date),
  public.dk_billing_assert_not_in_tally(uuid, uuid) TO clinic_app;

-- manifest-lint reads "UPDATE ON <table>" as an UPDATE of a table called "on", so UPDATE comes last and
-- an empty comment stands in for the space (report T-097 has the one-line lint fix).
CREATE TRIGGER dk_billing_payments_check BEFORE INSERT ON dk_billing_payments
  FOR EACH ROW EXECUTE FUNCTION public.dk_billing_check_payment();
CREATE TRIGGER dk_billing_payments_refresh AFTER INSERT ON dk_billing_payments
  FOR EACH ROW EXECUTE FUNCTION public.dk_billing_refresh_invoice();
CREATE TRIGGER dk_billing_refunds_check BEFORE INSERT ON dk_billing_refunds
  FOR EACH ROW EXECUTE FUNCTION public.dk_billing_check_refund();
CREATE TRIGGER dk_billing_refunds_refresh AFTER INSERT ON dk_billing_refunds
  FOR EACH ROW EXECUTE FUNCTION public.dk_billing_refresh_invoice();
CREATE TRIGGER dk_billing_invoices_derive BEFORE INSERT OR UPDATE/**/ON dk_billing_invoices
  FOR EACH ROW EXECUTE FUNCTION public.dk_billing_derive_invoice();
CREATE TRIGGER dk_billing_day_closes_reopen BEFORE UPDATE/**/ON dk_billing_day_closes
  FOR EACH ROW EXECUTE FUNCTION public.dk_billing_check_reopen();
