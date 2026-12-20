-- Dock fee-tally · 0001: per-visit Cash/UPI fee tally and day-close state.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_fee_tally_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_fee_tally_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  encounter_id    uuid NOT NULL,
  patient_id      uuid NOT NULL,
  fee_status      text NOT NULL DEFAULT 'due' CHECK (fee_status IN ('cash', 'upi', 'due')),
  amount_paise    integer NOT NULL DEFAULT 50000 CHECK (amount_paise >= 0),
  upi_reference   text CHECK (upi_reference IS NULL OR (btrim(upi_reference) <> '' AND length(upi_reference) <= 80)),
  receipt_number  text CHECK (receipt_number IS NULL OR (btrim(receipt_number) <> '' AND length(receipt_number) <= 40)),
  note            text CHECK (note IS NULL OR length(note) <= 200),
  recorded_by     uuid NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz,
  closed_by       uuid,
  UNIQUE (clinic_id, encounter_id),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id) ON DELETE CASCADE,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id)
);
CREATE INDEX dk_fee_tally_entries_clinic_date_idx
  ON dk_fee_tally_entries (clinic_id, recorded_at DESC);

SELECT app.enable_dock_rls('public.dk_fee_tally_entries', 'fee-tally');
