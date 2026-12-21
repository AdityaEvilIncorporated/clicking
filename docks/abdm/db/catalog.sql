-- Dock abdm: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('abdm', 'ABDM ABHA Sync', 'shell', 'ABHA health ID lookup, consent-backed FHIR record linking, and ABDM sandbox readiness.')
ON CONFLICT (id) DO NOTHING;
