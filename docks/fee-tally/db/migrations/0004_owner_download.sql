-- Dock fee-tally · 0004 (T-145): the clinic's owner can download these records after the dock is switched off.
-- See app.let_owner_download() in patient 0034.

SELECT app.let_owner_download('public.dk_fee_tally_entries');
SELECT app.let_owner_download('public.dk_fee_tally_day_closes');
SELECT app.let_owner_download('public.dk_fee_tally_cash_outs');
