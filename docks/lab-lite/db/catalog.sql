-- Dock lab-lite: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('lab-lite', 'Lab', 'v1', 'Order lab tests, record samples and results, and tell the patient a report is ready.')
ON CONFLICT (id) DO NOTHING;
