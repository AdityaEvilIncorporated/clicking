-- Dock patient-portal: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('patient-portal', 'Patient Portal', 'shell', 'Longitudinal patient portal for past visits, lab reports, and digital Rx history.')
ON CONFLICT (id) DO NOTHING;
