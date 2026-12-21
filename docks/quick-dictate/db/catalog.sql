-- Dock quick-dictate: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('quick-dictate', 'Quick Dictation', 'mvp', 'Push-to-talk short audio dictation up to 60 s with extractive Rx drafting, deterministic safety checks, immediate wipe, and Repeat Last Rx.')
ON CONFLICT (id) DO NOTHING;
