-- Dock ambient-scribe: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('ambient-scribe', 'Ambient scribe', 'mvp', 'Records the consultation in the browser, trims silence, uploads for extraction and wipes the audio within 5 minutes of Finish.')
ON CONFLICT (id) DO NOTHING;
