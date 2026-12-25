-- Dock billing · 0005 (T-142): a visit that is paid later is a bill from the start.
-- The rules live here, so no screen or API bug can break them:
--   * a visit has one bill for its consultation; another one needs the first refunded or written off;
--   * what is still due can be written off once, with a reason, by an owner, or by anyone when the
--     visit's token was cancelled or skipped;
--   * a written-off bill takes no payment. Money already on it stays, and can be refunded.
-- Deploy before the API of the same release.

ALTER TABLE dk_billing_invoices
  ADD COLUMN written_off_by   uuid,
  ADD COLUMN written_off_at   timestamptz,
  ADD COLUMN write_off_reason text
    CHECK (write_off_reason IS NULL OR (btrim(write_off_reason) <> '' AND length(write_off_reason) <= 240)),
  ADD CONSTRAINT dk_billing_write_off_complete
    CHECK (num_nonnulls(written_off_by, written_off_at, write_off_reason) IN (0, 3));

ALTER TABLE dk_billing_invoices DROP CONSTRAINT dk_billing_invoices_status_check;
ALTER TABLE dk_billing_invoices ADD CONSTRAINT dk_billing_invoices_status_check
  CHECK (status IN ('due', 'part_paid', 'paid', 'partially_refunded', 'refunded', 'written_off'));

-- For the list of earlier days that still have money due.
CREATE INDEX dk_billing_invoices_open_idx
  ON dk_billing_invoices (clinic_id, invoice_date) WHERE status IN ('due', 'part_paid');
CREATE INDEX dk_billing_invoices_visit_idx
  ON dk_billing_invoices (clinic_id, encounter_id) WHERE encounter_id IS NOT NULL;

-- As in 0002, plus the refusal of a written-off bill.
CREATE OR REPLACE FUNCTION public.dk_billing_check_payment() RETURNS trigger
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
    IF v_bill.status = 'written_off' THEN
      RAISE EXCEPTION 'bill is written off'
        USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_bill_not_written_off';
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

-- As in 0002, plus writing off.
CREATE OR REPLACE FUNCTION public.dk_billing_derive_invoice() RETURNS trigger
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

  IF TG_OP = 'INSERT' THEN
    IF NEW.written_off_at IS NOT NULL THEN
      RAISE EXCEPTION 'a new bill can not be written off'
        USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_something_due';
    END IF;
  ELSIF (NEW.written_off_at, NEW.written_off_by, NEW.write_off_reason)
        IS DISTINCT FROM (OLD.written_off_at, OLD.written_off_by, OLD.write_off_reason) THEN
    IF OLD.status NOT IN ('due', 'part_paid') OR NEW.paid_paise >= NEW.total_paise THEN
      RAISE EXCEPTION 'nothing is due on this bill'
        USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_something_due';
    END IF;
    IF app.current_clinic_role() IS DISTINCT FROM 'owner' AND NOT EXISTS (
      SELECT 1 FROM public.encounters e
       WHERE e.clinic_id = NEW.clinic_id AND e.id = NEW.encounter_id
         AND e.status IN ('cancelled', 'skipped')
    ) THEN
      RAISE EXCEPTION 'only an owner can write off what a patient owes'
        USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_write_off_by_owner';
    END IF;
  END IF;

  NEW.status := CASE
    WHEN NEW.refunded_paise > 0 AND NEW.refunded_paise >= NEW.paid_paise THEN 'refunded'
    WHEN NEW.paid_paise < NEW.total_paise AND NEW.written_off_at IS NOT NULL THEN 'written_off'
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

-- The consultation line is what makes a bill the visit's own bill. The lock makes two people who
-- bill the same visit at once go one after the other. Bills from before this migration stay as they are.
CREATE FUNCTION public.dk_billing_check_one_visit_bill() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE v_encounter uuid;
BEGIN
  SELECT i.encounter_id INTO v_encounter
    FROM public.dk_billing_invoices i
   WHERE i.clinic_id = NEW.clinic_id AND i.id = NEW.invoice_id;
  IF v_encounter IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('billing-visit:' || v_encounter, 0));
  IF EXISTS (
    SELECT 1
      FROM public.dk_billing_invoices i
      JOIN public.dk_billing_line_items li ON li.clinic_id = i.clinic_id AND li.invoice_id = i.id
     WHERE i.clinic_id = NEW.clinic_id AND i.encounter_id = v_encounter AND i.id <> NEW.invoice_id
       AND i.status NOT IN ('refunded', 'written_off')
       AND li.category = 'consultation'
  ) THEN
    RAISE EXCEPTION 'visit already has a bill'
      USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_one_bill_per_visit';
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION public.dk_billing_check_one_visit_bill() FROM PUBLIC;

CREATE TRIGGER dk_billing_line_items_one_visit_bill AFTER INSERT ON dk_billing_line_items
  FOR EACH ROW WHEN (NEW.category = 'consultation')
  EXECUTE FUNCTION public.dk_billing_check_one_visit_bill();
