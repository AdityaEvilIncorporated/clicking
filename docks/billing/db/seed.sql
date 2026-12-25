-- Dock billing: SYNTHETIC seed for the two seed clinics (patient DB). Idempotent. No real data, ever.
INSERT INTO dk_billing_invoices (
  clinic_id, patient_id, invoice_number, invoice_date, seq_number,
  subtotal_paise, cgst_paise, sgst_paise, total_paise, note, issued_by
)
SELECT c.clinic_id,
       p.id,
       'INV-20261221-0001',
       '2026-12-21'::date,
       1,
       50000,
       0,
       0,
       50000,
       'Synthetic OPD consultation seed invoice',
       c.clinic_id
  FROM clinic_mirror c
  JOIN LATERAL (
    SELECT id FROM patients WHERE clinic_id = c.clinic_id ORDER BY created_at ASC LIMIT 1
  ) p ON true
 WHERE c.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND NOT EXISTS (
     SELECT 1 FROM dk_billing_invoices i
      WHERE i.clinic_id = c.clinic_id AND i.invoice_number = 'INV-20261221-0001'
   );

INSERT INTO dk_billing_line_items (
  clinic_id, invoice_id, category, description, quantity, unit_price_paise,
  gst_bps, taxable_paise, cgst_paise, sgst_paise, line_total_paise, sort_order
)
SELECT i.clinic_id,
       i.id,
       'consultation',
       'OPD Consultation',
       1,
       50000,
       0,
       50000,
       0,
       0,
       50000,
       0
  FROM dk_billing_invoices i
 WHERE i.invoice_number = 'INV-20261221-0001'
   AND NOT EXISTS (
     SELECT 1 FROM dk_billing_line_items li
      WHERE li.clinic_id = i.clinic_id AND li.invoice_id = i.id
   );

-- Half cash, half UPI: the bill's status follows from these two rows (0002).
INSERT INTO dk_billing_payments (clinic_id, invoice_id, method, amount_paise, received_by)
SELECT i.clinic_id, i.id, m.method, 25000, i.clinic_id
  FROM dk_billing_invoices i
 CROSS JOIN (VALUES ('cash'), ('upi')) AS m (method)
 WHERE i.invoice_number = 'INV-20261221-0001'
   AND i.clinic_id IN ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1')
   AND NOT EXISTS (
     SELECT 1 FROM dk_billing_payments p
      WHERE p.clinic_id = i.clinic_id AND p.invoice_id = i.id
   );
