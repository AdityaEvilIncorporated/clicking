# Plan v4 for CC workers (D-023 to D-028)
from: HQ · 2026-12-20 02:45 IST

- DB split (D-024): control plane = clinics, users, Better Auth, memberships, plans/docks/entitlements, meters, flags (no PHI). Patient DB = patients, consents, encounters, prescriptions, audit_logs, event_outbox, drug master, formulary, every `dk_*` table, via `getClinicDb(clinicId)`. T-018 builds it. Until then, keep using the single DB, but never join control-plane and patient tables in one query and say in your report which side any new table belongs to.
- T-006 (merged): the outbox dispatcher and dock entitlements will read the patient-side `clinic_docks_cache` after T-018.
- T-008 (merged): drug master tables are patient-side; the importer needs a non-superuser loader path (T-018).
- T-015: backups are now GPG-encrypted (`BACKUP_GPG_PUBLIC_KEY`) and cover both DBs. Don't restructure packages/db (T-018 owns it). See the plan v4 notes in .collab/tasks/T-015.md.
- AI calls go through `AI_MODE` and the T-019 provider factory.
