-- Dock specialty-packs: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('specialty-packs', 'Specialty Packs', 'shell', 'Focused templates and workflows for pediatrics, dermatology, dental, and ob-gyn.')
ON CONFLICT (id) DO NOTHING;
