-- Dock billing: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('billing', 'Billing and Invoices', 'v1', 'Itemized OPD invoices, GST breakdowns, clinic UPI QR, printable receipts, and refunds.')
ON CONFLICT (id) DO NOTHING;
