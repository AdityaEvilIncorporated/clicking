-- T-137: these have no page or route yet, so the catalogue lists them as not built (like the
-- other shells). Nothing that a clinic, plan or deal saved earlier is changed.
UPDATE docks SET tier = 'shell'
WHERE id IN ('paper-rx-scan', 'mini-pharmacy', 'analytics', 'multi-location');
