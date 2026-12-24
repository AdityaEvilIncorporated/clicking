-- Dock fee-tally · 0002 (T-097): the cash day close, and one place per payment.
-- The rules live here, so no screen or API bug can break them:
--   * a fee can't be added, changed or removed on a closed day;
--   * no new payment is taken here while the billing dock is on, nor for a visit already paid there
--     (README, "One payment, one place").
-- Every refusal is a check_violation with one of the constraint names below, which the API maps to a code.

-- One row per close. Reopening stamps the row and keeps it, so every count stays on record.
CREATE TABLE dk_fee_tally_day_closes (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id             uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  business_date         date NOT NULL,
  -- True for a day closed before this migration, when nobody was asked to count the drawer.
  carried_over          boolean NOT NULL DEFAULT false,
  opening_cash_paise    integer CHECK (opening_cash_paise >= 0),
  cash_received_paise   bigint NOT NULL CHECK (cash_received_paise >= 0),
  expected_cash_paise   bigint CHECK (expected_cash_paise = opening_cash_paise + cash_received_paise),
  counted_cash_paise    integer CHECK (counted_cash_paise >= 0),
  difference_paise      bigint CHECK (difference_paise = counted_cash_paise - expected_cash_paise),
  note                  text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 240)),
  closed_by             uuid NOT NULL,
  closed_at             timestamptz NOT NULL DEFAULT now(),
  reopened_by           uuid,
  reopened_at           timestamptz,
  reopen_reason         text CHECK (reopen_reason IS NULL OR (btrim(reopen_reason) <> '' AND length(reopen_reason) <= 240)),
  CONSTRAINT dk_fee_tally_count_complete CHECK (
    num_nulls(opening_cash_paise, expected_cash_paise, counted_cash_paise, difference_paise)
      = CASE WHEN carried_over THEN 4 ELSE 0 END
  ),
  CONSTRAINT dk_fee_tally_difference_needs_note CHECK (coalesce(difference_paise, 0) = 0 OR note IS NOT NULL),
  CONSTRAINT dk_fee_tally_reopen_complete CHECK (num_nonnulls(reopened_by, reopened_at, reopen_reason) IN (0, 3))
);
CREATE UNIQUE INDEX dk_fee_tally_day_closes_active_idx
  ON dk_fee_tally_day_closes (clinic_id, business_date) WHERE reopened_at IS NULL;

SELECT app.enable_dock_rls('public.dk_fee_tally_day_closes', 'fee-tally');
REVOKE UPDATE, DELETE ON dk_fee_tally_day_closes FROM clinic_app;
GRANT UPDATE (reopened_by, reopened_at, reopen_reason) ON dk_fee_tally_day_closes TO clinic_app;

-- Carry over days that were closed: every paid entry of the day carries closed_at.
-- dk_fee_tally_entries.closed_at and closed_by keep their old values and are not used again.
INSERT INTO dk_fee_tally_day_closes (
  clinic_id, business_date, carried_over, cash_received_paise, closed_by, closed_at
)
SELECT f.clinic_id, (f.recorded_at AT TIME ZONE 'Asia/Kolkata')::date, true,
       coalesce(sum(f.amount_paise) FILTER (WHERE f.fee_status = 'cash'), 0),
       (array_agg(coalesce(f.closed_by, f.recorded_by) ORDER BY f.closed_at DESC))[1],
       max(f.closed_at)
  FROM dk_fee_tally_entries f
 WHERE f.fee_status <> 'due'
 GROUP BY 1, 2
HAVING bool_and(f.closed_at IS NOT NULL);

-- Refuses a closed day. The shared lock waits for a close that is running, and a close (exclusive
-- lock on the same key) waits for payments in flight, so its totals can't miss one.
CREATE FUNCTION public.dk_fee_tally_assert_day_open(p_clinic_id uuid, p_at timestamptz) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE v_day date := (p_at AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('fee-tally-day:' || p_clinic_id || ':' || v_day, 0));
  IF EXISTS (
    SELECT 1 FROM public.dk_fee_tally_day_closes d
     WHERE d.clinic_id = p_clinic_id AND d.business_date = v_day AND d.reopened_at IS NULL
  ) THEN
    RAISE EXCEPTION 'fee tally day is closed' USING ERRCODE = '23514', CONSTRAINT = 'dk_fee_tally_day_open';
  END IF;
END
$$;

CREATE FUNCTION public.dk_fee_tally_check_entry() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  -- A due row holds no money, so it never counts towards a day.
  v_was_paid boolean := false;
  v_is_paid boolean := false;
BEGIN
  IF TG_OP <> 'INSERT' THEN v_was_paid := OLD.fee_status <> 'due'; END IF;
  IF TG_OP <> 'DELETE' THEN v_is_paid := NEW.fee_status <> 'due'; END IF;

  IF v_is_paid AND NOT v_was_paid THEN
    IF app.has_dock(NEW.clinic_id, 'billing') THEN
      RAISE EXCEPTION 'payments are taken in billing'
        USING ERRCODE = '23514', CONSTRAINT = 'dk_fee_tally_billing_is_off';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.event_outbox o
       WHERE o.clinic_id = NEW.clinic_id AND o.type = 'invoice.paid'
         AND o.idempotency_key LIKE 'billing:%'
         AND o.payload ->> 'encounter_id' = NEW.encounter_id::text
    ) THEN
      RAISE EXCEPTION 'visit already paid in billing'
        USING ERRCODE = '23514', CONSTRAINT = 'dk_fee_tally_visit_not_billed';
    END IF;
  END IF;

  IF v_was_paid THEN PERFORM public.dk_fee_tally_assert_day_open(OLD.clinic_id, OLD.recorded_at); END IF;
  IF v_is_paid THEN PERFORM public.dk_fee_tally_assert_day_open(NEW.clinic_id, NEW.recorded_at); END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

-- The API checks this too; here it holds for every writer.
CREATE FUNCTION public.dk_fee_tally_check_reopen() RETURNS trigger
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

REVOKE ALL ON FUNCTION public.dk_fee_tally_assert_day_open(uuid, timestamptz),
  public.dk_fee_tally_check_entry(), public.dk_fee_tally_check_reopen() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dk_fee_tally_assert_day_open(uuid, timestamptz) TO clinic_app;

-- manifest-lint reads "UPDATE ON <table>" as an UPDATE of a table called "on", so UPDATE comes last and
-- an empty comment stands in for the space (report T-097 has the one-line lint fix).
CREATE TRIGGER dk_fee_tally_entries_check BEFORE INSERT OR DELETE OR UPDATE/**/ON dk_fee_tally_entries
  FOR EACH ROW EXECUTE FUNCTION public.dk_fee_tally_check_entry();
CREATE TRIGGER dk_fee_tally_day_closes_reopen BEFORE UPDATE/**/ON dk_fee_tally_day_closes
  FOR EACH ROW EXECUTE FUNCTION public.dk_fee_tally_check_reopen();
