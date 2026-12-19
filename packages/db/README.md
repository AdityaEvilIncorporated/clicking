# @clinic-os/db

Postgres 16 schema, migrations, RLS and request-context helpers (T-005, D-009, D-012). Vanilla Postgres via `DATABASE_URL` only: no vendor SDKs.

## Layout
- `migrations/NNNN_*.sql`: the source of truth for tables, roles, RLS policies, grants and triggers. Plain SQL, applied in order by `src/migrate.ts` (records them in `public.schema_migrations`, one transaction each, advisory-locked).
- `src/schema.ts`: Drizzle tables for typed queries. Enum values come from `@clinic-os/schemas`. `test/schema.db.test.ts` fails on any drift from the migrated database; `src/schema.test.ts` fails if a column name or allowed value differs from the Zod contracts.
- `src/client.ts`: `createDb(url)`, `withClinic(db, { userId, clinicId }, fn)`, `withUser(db, { userId }, fn)`.
- `src/seed.ts`: synthetic seed (dock catalogue, one plan, two test clinics). No real data, ever.

## Roles
| Role | Used by | Can |
|---|---|---|
| migration owner (`clinic_dev` locally) | `migrate`, `seed` | owns every table. Never used by the API |
| `clinic_app` | the API | clinic data through RLS only. Not superuser, not owner, NOBYPASSRLS, member of no role |
| `clinic_auth` | Better Auth (T-009) | `users`, `sessions`, `accounts`, `verifications` only; cannot set `is_super_admin` |
| `clinic_security` | nobody logs in | owns the SECURITY DEFINER lookups (`current_clinic_id()`, `has_dock()` …) with SELECT-only policies |

Migrations create the roles `NOLOGIN`. Each environment gives `clinic_app`/`clinic_auth` a login and password from its secrets (T-013); locally `pnpm --filter @clinic-os/db dev-roles` sets the placeholder password (loopback databases only).

## How RLS works
Every table has RLS enabled and forced. The API runs each request in a transaction via `withClinic`, which calls `set_config('app.user_id', …, true)` and `set_config('app.clinic_id', …, true)` (= `SET LOCAL`, safe behind PgBouncer transaction pooling). Policies use `app.current_clinic_id()`, which returns the clinic only while the user has an **active membership** in it. Missing, empty or malformed settings become NULL and match nothing (deny, never error-open). Super admins see platform tables (docks, plans, subscriptions, overrides, dock requests), never another clinic's patients, encounters or prescriptions.

Append-only: `audit_logs` and `consents` (triggers block UPDATE/DELETE, and TRUNCATE on audit_logs, even for the owner). Approved `prescriptions` versions are frozen, and a CHECK refuses `status = 'approved'` unless every medicine has generic_salt, dose, frequency and duration (D-007).

## Dock tables
A dock migration creates `dk_<dock_id_with_underscores>_<name>` with `clinic_id uuid NOT NULL`, then:
```sql
SELECT app.enable_dock_rls('public.dk_reception_queue_tokens', 'reception-queue');
```
That checks the name and column, forces RLS, grants `clinic_app`, and adds the one policy `clinic_id = app.current_clinic_id() AND app.has_dock(clinic_id, '<dock>')`.

## Commands (from the repo root)
```bash
docker compose -f docker-compose.dev.yml up -d --wait
pnpm --filter @clinic-os/db migrate     # DATABASE_URL or the local dev URL
pnpm --filter @clinic-os/db seed        # synthetic only
pnpm --filter @clinic-os/db dev-roles   # local logins for clinic_app / clinic_auth
pnpm test:db                            # recreates clinic_os_test, migrates, runs *.db.test.ts
```

## Drug master (T-008, migration 0005)
- `salts` (NRCeS CDCI-style generics: classes, adult `max_daily_mg`) and `allergy_groups` (allergen → classes/salts): global, read by any signed-in user, written by a super admin or the importer.
- `drugs_master` rows carry `ingredients` (`[{salt, strength_mg}]`, CHECKed), `drug_classes`, and generated matcher keys `brand_key` (`app.drug_key`) and `brand_phonetic` (`app.drug_phonetic`, Double Metaphone). One brand per clinic (`clinic_id NULL` = global).
- `alias_phonetics.dmetaphone` must equal `app.drug_phonetic(alias)` (CHECK).
- `doctor_formulary` is clinic-scoped; writes must point at a drug the clinic can see and an active member doctor.
- `src/drugs`: `matchDrug` (formulary → exact → pg_trgm → dmetaphone + aliases, composite score, GREEN/AMBER/RED), `addCustomBrand` (owner/doctor only, `source = 'custom'`), `recordFormularyUse`, `loadSafetyRules` + `toSafetyMed` for `@clinic-os/safety`.
- Data: `pnpm --filter @clinic-os/drug-import run import` (synthetic samples; see tools/drug-import/README.md).
