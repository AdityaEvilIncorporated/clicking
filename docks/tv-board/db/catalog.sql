-- Dock tv-board: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES ('tv-board', 'Waiting Room TV', 'v1', 'Frameless waiting room TV token board with live SSE updates and clinic privacy controls.')
ON CONFLICT (id) DO NOTHING;
