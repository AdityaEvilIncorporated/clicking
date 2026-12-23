-- T-051 contract · patient 0017: lets the lab dock publish its events. Payloads carry ids only.
-- Must match EventTypeSchema in packages/schemas/src/events.ts.
ALTER TABLE event_outbox DROP CONSTRAINT event_outbox_type_check;
ALTER TABLE event_outbox ADD CONSTRAINT event_outbox_type_check CHECK (
  type IN (
    'encounter.created', 'rx.approved', 'invoice.paid',
    'lab.ordered', 'lab.resulted', 'lab.shared'
  )
);
