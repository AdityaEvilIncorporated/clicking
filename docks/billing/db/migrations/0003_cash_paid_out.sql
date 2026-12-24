-- Dock billing · 0003 (T-115): cash paid out of the drawer, for example for printer paper.
-- The rules live here, so no screen or API bug can break them:
--   * an entry is never edited or deleted: a mistake is cancelled once, with a reason;
--   * a closed day takes no entry and no cancellation;
--   * a day close stores what was paid out, and its expected cash takes that off.
-- Deploy with the API of the same release. The old API can still close a day without paid-out cash.

CREATE TABLE dk_billing_cash_outs (
  -- Made by the screen, so sending the same entry twice records it once.
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  amount_paise   integer NOT NULL CHECK (amount_paise > 0),
  purpose        text NOT NULL CHECK (btrim(purpose) <> '' AND length(purpose) <= 160),
  paid_by        uuid NOT NULL,
  paid_at        timestamptz NOT NULL DEFAULT now(),
  -- The IST day the cash left the drawer.
  paid_on        date NOT NULL GENERATED ALWAYS AS ((paid_at AT TIME ZONE 'Asia/Kolkata')::date) STORED,
  cancelled_by   uuid,
  cancelled_at   timestamptz,
  cancel_reason  text CHECK (cancel_reason IS NULL OR (btrim(cancel_reason) <> '' AND length(cancel_reason) <= 240)),
  CONSTRAINT dk_billing_cash_out_cancel_complete
    CHECK (num_nonnulls(cancelled_by, cancelled_at, cancel_reason) IN (0, 3))
);
CREATE INDEX dk_billing_cash_outs_day_idx ON dk_billing_cash_outs (clinic_id, paid_on);

SELECT app.enable_dock_rls('public.dk_billing_cash_outs', 'billing');
REVOKE UPDATE, DELETE ON dk_billing_cash_outs FROM clinic_app;
GRANT UPDATE (cancelled_by, cancelled_at, cancel_reason) ON dk_billing_cash_outs TO clinic_app;

ALTER TABLE dk_billing_day_closes
  ADD COLUMN cash_paid_out_paise bigint NOT NULL DEFAULT 0 CHECK (cash_paid_out_paise >= 0);
-- The unnamed check on expected_cash_paise in 0002.
ALTER TABLE dk_billing_day_closes DROP CONSTRAINT dk_billing_day_closes_check;
ALTER TABLE dk_billing_day_closes ADD CONSTRAINT dk_billing_expected_cash
  CHECK (expected_cash_paise = opening_cash_paise + cash_received_paise - cash_refunded_paise - cash_paid_out_paise);

CREATE FUNCTION public.dk_billing_check_cash_out() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'cash entry is already cancelled'
      USING ERRCODE = '23514', CONSTRAINT = 'dk_billing_cash_out_not_cancelled';
  END IF;
  PERFORM public.dk_billing_assert_day_open(NEW.clinic_id, (NEW.paid_at AT TIME ZONE 'Asia/Kolkata')::date);
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.dk_billing_check_cash_out() FROM PUBLIC;

-- "UPDATE/**/ON" keeps manifest-lint from reading "on" as a table name (0002).
CREATE TRIGGER dk_billing_cash_outs_check BEFORE INSERT OR UPDATE/**/ON dk_billing_cash_outs
  FOR EACH ROW EXECUTE FUNCTION public.dk_billing_check_cash_out();
