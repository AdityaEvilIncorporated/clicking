-- Dock billing · 0006 (T-145): the clinic's owner can download these records after the dock is switched off.
-- See app.let_owner_download() in patient 0034.

SELECT app.let_owner_download('public.dk_billing_day_closes');
SELECT app.let_owner_download('public.dk_billing_cash_outs');
