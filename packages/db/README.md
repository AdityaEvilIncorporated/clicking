# @clinic-os/db

Postgres 16 schema, migrations, RLS and request-context helpers (T-005, D-009, D-012), split into a **control plane** and **per-clinic patient DBs** (D-024, T-018). Vanilla Postgres URLs only: no vendor SDKs.

## Topology (D-024)
| Database | Holds | App connects as |
|---|---|---|
| Control plane (`CONTROL_DATABASE_URL`) | users, auth tables, clinics, memberships, docks, plans, subscriptions, overrides, usage meters, feature flags, the per-clinic sync queue. **Never PHI** (`test/control.db.test.ts` fails if a PHI table or column appears) | `clinic_app`, `clinic_auth` (Better Auth), `clinic_sync` (mirror sync worker) |
| Patient DB (`DEFAULT_PATIENT_DATABASE_URL`, or a clinic's own BYO DB) | patients, encounters, prescriptions, consents, audit_logs, event_outbox, drug master, `dk_*` dock tables, and three **mirrors**: `clinic_mirror`, `clinic_docks_cache`, `clinic_members_cache` | `clinic_app`, `clinic_outbox` |

`getClinicDb(clinicId)` (in `src/router.ts`, `createClinicDbRouter`) returns the clinic's patient DB: the default one, or its own when `clinics.patient_db_url_enc` is set. Pools are kept in a bounded LRU (default 8); an evicted pool is closed. `router.withClinic(ctx, fn)` is what request code uses: it checks in the control plane that the user is an active member, refreshes the patient DB's mirrors if they are stale, then runs `withClinic` on the patient DB.

### Why mirrors
RLS can't join across databases. The patient DB's `app.current_clinic_id()` / `app.has_dock()` keep their signatures but read the mirrors. The control plane bumps `clinic_sync_state.version` in the same transaction as any membership, override, subscription or plan-dock change (triggers). Two paths copy it over:
- per request: `router.ensureFresh()` compares the control version with the mirror's and refreshes when behind, or when `refresh_after` has passed (the next moment a dock switches on by the clock, e.g. a subscription start);
- background: `syncPendingClinics()` (role `clinic_sync`) drains the queue with per-clinic backoff.

A refresh is a JSON snapshot (`app.mirror_snapshot`, ids and roles only) **signed with HMAC-SHA256** and applied by `app.apply_clinic_mirror(payload, sig)`, which verifies the signature in SQL with a key the owner installed (`app.install_mirror_key`) and refuses replays. `clinic_app` cannot write the mirrors directly. Per-dock trial expiry is checked against the clock, so an expired trial closes without a refresh.

### Encrypted BYO URLs
`clinics.patient_db_url_enc` = `v1.` + base64url(12-byte random IV | ciphertext | 16-byte tag), AES-256-GCM with `CLINIC_DB_ENCRYPTION_KEY` (32 bytes, base64), additional data bound to the clinic id. WebCrypto only (`src/crypto.ts`), so the Worker can decrypt. Wrong key, tampering or another clinic's ciphertext fail with a fixed message; the URL and key are never logged. The same key derives (HKDF) the mirror-signing key. `clinic_app` cannot read the column; only a super admin can set it (`app.set_clinic_patient_db`).

### BYO onboarding (`src/onboarding.ts`)
`onboardByoPatientDb()` connects with the clinic DB's owner URL, requires Postgres ≥ 16 and `pg_trgm`, `fuzzystrmatch`, `pgcrypto`, runs the patient migrations, installs the mirror key, gives `clinic_app` a fresh random password (unless an app URL is given) and checks it is NOSUPERUSER/NOBYPASSRLS, requires an owner-confirmed region note naming Mumbai, then stores the encrypted URL as a super admin. Moving existing rows from the shared DB is a separate manual step.

## Layout
- `migrations/control/NNNN_*.sql` and `migrations/patient/NNNN_*.sql`: the source of truth (roles, tables, RLS, grants, triggers). Plain SQL, applied in order by `src/migrate.ts` (`migrateControl`, `migratePatient`), recorded in each DB's `schema_migrations` as `control/…`, `patient/…`, `docks/<id>/…`. One transaction each, advisory-locked.
- `src/schema/control.ts`, `src/schema/patient.ts`: Drizzle tables per database (`src/schema.ts` re-exports both). `test/schema.db.test.ts` fails on drift from either migrated DB.
- `src/client.ts`: `createDb(url)`, `withClinic(db, { userId, clinicId }, fn)`, `withUser(db, { userId }, fn)`. Worker code imports `@clinic-os/db/client` and `@clinic-os/db/router`, never the package root (node:fs).
- `src/seed.ts`: synthetic seed (`seedControl`, `seedPatient`). No real data, ever.

## Managed Postgres readiness
Everything runs as a **non-superuser owner** with CREATEROLE (Supabase/Aiven style); `pnpm test:db` migrates as `clinic_migrator` (NOSUPERUSER, NOBYPASSRLS) to prove it. `app.force_rls(table)` enables + forces RLS and adds a `migration_owner` policy for the owner, so seeds, the drug importer and dock seeds work under FORCE RLS without BYPASSRLS. Both sets end with a Supabase hardening migration: `anon`/`authenticated` lose every privilege (including default privileges); a no-op where those roles don't exist.

## Roles
| Role | DB | Can |
|---|---|---|
| migration owner | both | owns every table (via `migration_owner` policies). Never used by the API |
| `clinic_app` | both | clinic data through RLS only. Not superuser, not owner, NOBYPASSRLS, member of no role. Cannot read `patient_db_url_enc` or write mirrors directly |
| `clinic_auth` | control | `users`, `sessions`, `accounts`, `verifications` only; cannot set `is_super_admin` |
| `clinic_sync` | control | the sync queue + `app.mirror_snapshot()` (ids/roles only) |
| `clinic_outbox` | patient | `event_outbox` delivery columns only (T-006) |
| `clinic_security` | both | nobody logs in; owns the SECURITY DEFINER helpers |
| `backup_reader` | both | the one BYPASSRLS role (read-only, D-030, `infra/backup/create-backup-role.sql`) |

Migrations create the roles `NOLOGIN`. Each environment gives them logins from its secrets; locally `pnpm --filter @clinic-os/db dev-roles` sets the placeholder password (loopback databases only).

## How RLS works
Every table has RLS enabled and forced. Each request runs in a transaction via `withClinic`, which sets `app.user_id` / `app.clinic_id` with `set_config(…, true)` (= `SET LOCAL`). Policies use `app.current_clinic_id()`: the clinic only while the user is an **active member** (control: `clinic_memberships`; patient: `clinic_members_cache`). Missing or malformed settings become NULL and match nothing. Super admins see platform tables in the control plane, never another clinic's patient data (the patient DB has no super admin at all).

Append-only: `audit_logs` and `consents`. Approved `prescriptions` are frozen, and a CHECK refuses `status = 'approved'` unless every medicine has generic_salt, dose, frequency and duration (D-007).

## Dock tables
Dock migrations (`docks/<id>/db/migrations/NNNN_*.sql`) apply to **patient DBs**; FK `clinic_id` → `clinic_mirror (clinic_id)`, then `SELECT app.enable_dock_rls('public.dk_<dock>_<name>', '<dock>')`. The dock's catalogue row lives in `docks/<id>/db/catalog.sql` and applies to the **control plane** on every migrate (manifest-lint checks both).

## Commands (from the repo root)
```bash
docker compose -f docker-compose.dev.yml up -d --wait   # control :5432, patient :5434
pnpm --filter @clinic-os/db migrate     # [all|control|patient]; CONTROL_/PATIENT_OWNER_DATABASE_URL or local dev
pnpm --filter @clinic-os/db seed        # synthetic only, both DBs
pnpm --filter @clinic-os/db dev-roles   # local logins for the app roles
pnpm test:db                            # recreates the test DBs, migrates as a non-superuser, runs *.db.test.ts
```
A non-local patient DB needs `CLINIC_DB_ENCRYPTION_KEY` for `migrate` (mirror key) and `seed`.

## Drug master (T-008)
Lives in each patient DB. `salts`, `allergy_groups`, `drugs_master`, `alias_phonetics` are global (written by the owner/importer); `doctor_formulary` is clinic-scoped. `src/drugs`: `matchDrug`, `addCustomBrand`, `recordFormularyUse`, `loadSafetyRules`. Data: tools/drug-import/README.md.

Whole lists (T-057, patient 0024): `drug_lists` and `drug_list_rows` hold an uploaded list and the one before it; `salt_reviews` holds what a pharmacist signed. `clinic_app` can't write any of them: changes go through `app.apply_drug_command()`, signed like the mirror refresh (`src/drugs/lists.ts`). Brands are never deleted, only `listed = false`. `app.drug_unchecked()` says what nobody confirmed. `matchDrug` searches through `app.drug_candidates()`.
