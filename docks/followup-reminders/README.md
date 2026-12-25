# Follow-up Reminders (`followup-reminders` dock)

V1 dock that automatically enqueues scheduled post-visit follow-up reminders from approved prescriptions (`event_outbox` `rx.approved` subscriber) and lets clinic staff manage Due Today, Upcoming, and Sent queues with compliant single-language English or Hindi reminders.

## Key features
- **Database**: `dk_followup_reminders_items` with forced Postgres RLS (`app.enable_dock_rls('public.dk_followup_reminders_items', 'followup-reminders')`) and a partial unique index on `(clinic_id, prescription_id)` for idempotent outbox retries.
- **Event subscriber (Port 1)**: `rx.approved` inspects `prescriptions.structured_rx.follow_up` and latest `consents` (`whatsapp_rx`), upserting a pending reminder row when a follow-up offset or date is present.
- **API (`/api/d/followup-reminders/*`)**:
  - `GET /queue?filter=due|upcoming|sent|all` (optional `patient_id` filter)
  - `POST /items` (manual follow-up schedule)
  - `POST /items/:id/dispatch` (metered `reminders_sent`; consent gate enforced unless staff explicitly selects `mode: 'wa_me'`; Meta Cloud API via `@clinic-os/station/integrations` or neutral `wa.me` deep link; zero-PII `audit_logs`)
  - `PATCH /items/:id` (mark `completed` / `dismissed` / `pending`, reschedule `due_date`, or switch `language`)
- **UI**: `/followup-reminders` minimalist queue page with EN / हिन्दी single-language preview toggle, consent status pill, 1-click dispatch/complete actions, and lazy `patient.profile.tab` + `reception.side-panel` slots.

## Privacy & safety
- Strictly **one language** per reminder message (EN or HI, never mixed).
- Reminder text carries non-clinical scheduling details only (no diagnoses or medications).
- Zero PII logged to console or `audit_logs` metadata.
