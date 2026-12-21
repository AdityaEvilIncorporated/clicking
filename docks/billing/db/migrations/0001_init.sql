-- Dock billing · 0001: itemized OPD invoices, GST breakdown (integer paise), and refunds.
-- Applied to every PATIENT DB (D-024). The catalogue row is in ../catalog.sql (control plane).
-- Dock tables: dk_billing_*, clinic_id uuid NOT NULL, RLS via app.enable_dock_rls (AGENTS A1.2).

CREATE TABLE dk_billing_invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  encounter_id    uuid,
  patient_id      uuid NOT NULL,
  invoice_number  text NOT NULL CHECK (btrim(invoice_number) <> '' AND length(invoice_number) <= 40),
  invoice_date    date NOT NULL,
  seq_number      integer NOT NULL CHECK (seq_number > 0),
  status          text NOT NULL DEFAULT 'due'
                  CHECK (status IN ('due', 'paid', 'partially_refunded', 'refunded')),
  payment_method  text CHECK (payment_method IS NULL OR payment_method IN ('cash', 'upi', 'card', 'other')),
  upi_reference   text CHECK (upi_reference IS NULL OR (btrim(upi_reference) <> '' AND length(upi_reference) <= 80)),
  clinic_gstin    text CHECK (clinic_gstin IS NULL OR clinic_gstin ~ '^[0-9A-Z]{15}$'),
  subtotal_paise  integer NOT NULL CHECK (subtotal_paise >= 0),
  cgst_paise      integer NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  sgst_paise      integer NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  total_paise     integer NOT NULL CHECK (total_paise = subtotal_paise + cgst_paise + sgst_paise),
  paid_paise      integer NOT NULL DEFAULT 0 CHECK (paid_paise >= 0 AND paid_paise <= total_paise),
  refunded_paise  integer NOT NULL DEFAULT 0 CHECK (refunded_paise >= 0 AND refunded_paise <= paid_paise),
  note            text CHECK (note IS NULL OR length(note) <= 240),
  issued_by       uuid NOT NULL,
  issued_at       timestamptz NOT NULL DEFAULT now(),
  paid_at         timestamptz,
  UNIQUE (clinic_id, id),
  UNIQUE (clinic_id, invoice_number),
  UNIQUE (clinic_id, invoice_date, seq_number),
  FOREIGN KEY (clinic_id, encounter_id) REFERENCES encounters (clinic_id, id) ON DELETE SET NULL,
  FOREIGN KEY (clinic_id, patient_id) REFERENCES patients (clinic_id, id)
);
CREATE INDEX dk_billing_invoices_clinic_date_idx
  ON dk_billing_invoices (clinic_id, invoice_date DESC, seq_number DESC);
CREATE INDEX dk_billing_invoices_clinic_patient_idx
  ON dk_billing_invoices (clinic_id, patient_id);

CREATE TABLE dk_billing_line_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  invoice_id        uuid NOT NULL,
  category          text NOT NULL CHECK (category IN ('consultation', 'procedure', 'consumable', 'other')),
  description       text NOT NULL CHECK (btrim(description) <> '' AND length(description) <= 160),
  quantity          integer NOT NULL DEFAULT 1 CHECK (quantity > 0 AND quantity <= 1000),
  unit_price_paise  integer NOT NULL CHECK (unit_price_paise >= 0 AND unit_price_paise <= 50000000),
  gst_bps           integer NOT NULL DEFAULT 0 CHECK (gst_bps >= 0 AND gst_bps <= 2800),
  taxable_paise     integer NOT NULL CHECK (taxable_paise = quantity * unit_price_paise),
  cgst_paise        integer NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
  sgst_paise        integer NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
  line_total_paise  integer NOT NULL CHECK (line_total_paise = taxable_paise + cgst_paise + sgst_paise),
  sort_order        integer NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, invoice_id) REFERENCES dk_billing_invoices (clinic_id, id) ON DELETE CASCADE
);
CREATE INDEX dk_billing_line_items_invoice_idx
  ON dk_billing_line_items (clinic_id, invoice_id, sort_order);

CREATE TABLE dk_billing_refunds (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
  invoice_id    uuid NOT NULL,
  amount_paise  integer NOT NULL CHECK (amount_paise > 0),
  method        text NOT NULL CHECK (method IN ('cash', 'upi', 'card', 'other')),
  reason        text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 240),
  reference     text CHECK (reference IS NULL OR (btrim(reference) <> '' AND length(reference) <= 80)),
  refunded_by   uuid NOT NULL,
  refunded_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (clinic_id, invoice_id) REFERENCES dk_billing_invoices (clinic_id, id) ON DELETE CASCADE
);
CREATE INDEX dk_billing_refunds_invoice_idx
  ON dk_billing_refunds (clinic_id, invoice_id, refunded_at DESC);

SELECT app.enable_dock_rls('public.dk_billing_invoices', 'billing');
SELECT app.enable_dock_rls('public.dk_billing_line_items', 'billing');
SELECT app.enable_dock_rls('public.dk_billing_refunds', 'billing');
