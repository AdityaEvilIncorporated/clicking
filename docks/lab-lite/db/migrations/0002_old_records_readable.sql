-- Dock lab-lite · 0002 (T-123): lab orders and results stay readable after the dock is switched off.
-- Reading only: see app.keep_dock_records_readable() in patient 0025. The clinic's test list is not a
-- patient record and stays hidden: every order holds its own copy of the tests.

SELECT app.keep_dock_records_readable('public.dk_lab_lite_orders');
SELECT app.keep_dock_records_readable('public.dk_lab_lite_order_items');
SELECT app.keep_dock_records_readable('public.dk_lab_lite_results');
