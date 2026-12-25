-- Dock vitals-panel · 0002 (T-123): recorded vitals stay readable after the dock is switched off.
-- Reading only: see app.keep_dock_records_readable() in patient 0025.

SELECT app.keep_dock_records_readable('public.dk_vitals_panel_entries');
