-- T-073 · control 0017: what each clinic has paid AnAtom. Zero PHI.
--
-- One row per payment. A row never changes and is never deleted: a wrong entry is cancelled by a
-- second row that points at it (`reverses_id`) and says why in `note`. Only a Super Admin reads or
-- adds. What is due is not stored: it follows from the clinic's deal (control 0016).

CREATE TABLE clinic_payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinics (id),
  amount_paise  integer NOT NULL CHECK (amount_paise > 0),
  paid_on       date NOT NULL,
  method        text NOT NULL CHECK (method IN ('upi', 'bank_transfer', 'cash', 'card')),
  reference     text CHECK (btrim(reference) <> '' AND length(reference) <= 100),
  note          text CHECK (btrim(note) <> '' AND length(note) <= 500),
  -- Unique: an entry is reversed once.
  reverses_id   uuid UNIQUE REFERENCES clinic_payments (id),
  created_by    uuid REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (reverses_id IS NULL OR note IS NOT NULL)
);
CREATE INDEX clinic_payments_clinic ON clinic_payments (clinic_id, paid_on);

SELECT app.force_rls('public.clinic_payments');

-- A reversal cancels one real payment of the same clinic, in full.
CREATE FUNCTION app.trg_check_reversal() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.reverses_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.clinic_payments p
     WHERE p.id = NEW.reverses_id AND p.reverses_id IS NULL
       AND p.clinic_id = NEW.clinic_id AND p.amount_paise = NEW.amount_paise
  ) THEN
    RAISE EXCEPTION 'a reversal matches one payment of the same clinic' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER clinic_payments_reversal BEFORE INSERT ON clinic_payments
  FOR EACH ROW EXECUTE FUNCTION app.trg_check_reversal();

-- No UPDATE or DELETE for anyone.
GRANT SELECT, INSERT ON clinic_payments TO clinic_app;
CREATE POLICY app_super_read ON clinic_payments FOR SELECT TO clinic_app USING (app.is_super_admin());
CREATE POLICY app_super_add ON clinic_payments FOR INSERT TO clinic_app
  WITH CHECK (app.is_super_admin() AND created_by = app.current_user_id());
