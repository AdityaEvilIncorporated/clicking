-- Dock followup-reminders: its row in the control plane's dock catalogue (applied on every migrate, idempotent).

INSERT INTO docks (id, name, tier, description)
VALUES (
  'followup-reminders',
  'Follow-up Reminders',
  'v1',
  'Automated post-visit follow-up queue from approved Rx with compliant wa.me or Meta Cloud API dispatch.'
)
ON CONFLICT (id) DO NOTHING;
