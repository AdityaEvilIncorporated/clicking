# Lab (`lab-lite`)

The doctor orders tests in the consultation, staff mark the sample collected and enter the result
(typed values or a report file), and the patient is told that a report is ready.

Steps: `ordered` → `collected` → `resulted` → `shared`. An order can be cancelled with a reason
until it has a result. A correction adds a new version and keeps the old one. Triggers in
`db/migrations/0001_init.sql` enforce this, whatever the API does.

| Who | Can |
|---|---|
| Owner, doctor | everything, including the test list |
| Nurse | collect samples, enter and correct results, cancel, tell the patient |
| Receptionist | see orders and their status, tell the patient; never sees or edits results |

Rules to keep:
- Nothing interprets a result. Staff tick "Abnormal"; the reference range is text the clinic typed.
- The WhatsApp message (`SHARE_MESSAGE`) never contains a name, test or value, and needs the
  patient's latest `whatsapp_rx` consent to be a yes.
- Report files are checked by their first bytes (PDF, PNG, JPEG, up to 5 MB) and are downloaded only
  through `/orders/:id/files/:fileId`.
- Audit rows hold codes and counts only.

| Path | What |
|---|---|
| `manifest.ts` | routes, slots, tables, meter and the settings schema |
| `api/` | routes under `/api/d/lab-lite/*`; `schemas.ts` is shared with the UI |
| `ui/` | `LabPage`, the `consult.actions` slot and the `patient.profile.tab` slot |
| `db/` | tables and step rules, catalogue row, made-up seed |
| `tests/` | manifest, API, UI, and database tests (`pnpm test:db`) |
