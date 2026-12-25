-- Dock billing · 0004 (T-123): bills stay readable after the dock is switched off, with their lines,
-- payments and refunds. Reading only: see app.keep_dock_records_readable() in patient 0025. Day
-- closes and cash paid out stay hidden.

SELECT app.keep_dock_records_readable('public.dk_billing_invoices');
SELECT app.keep_dock_records_readable('public.dk_billing_line_items');
SELECT app.keep_dock_records_readable('public.dk_billing_payments');
SELECT app.keep_dock_records_readable('public.dk_billing_refunds');
