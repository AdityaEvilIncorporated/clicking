# Testing

Run everything from the repo root (L-003). One root lockfile (L-002).

## Setup (once per clone)
```bash
nvm install                               # Node from .nvmrc (24.24.0)
corepack enable                           # pnpm from package.json "packageManager" (10.28.0)
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps chromium   # matches pinned @playwright/test (L-001)
```

## Full suite (what CI runs, in order)
```bash
pnpm format:check # Prettier, whole repo (`pnpm format` fixes it)
pnpm typecheck   # tsc strict: root configs + every workspace package
pnpm lint        # eslint . (incl. clinic-os/dock-isolation) + the rule's fixture test + manifest-lint
pnpm test        # vitest run: all *.test.ts(x) under apps/ packages/ docks/ tools/ evals/ + tests/locked/
pnpm dock:matrix # dock combinations (all on, all off, each alone); also part of pnpm test
pnpm e2e         # playwright: smoke test per app (web 5173, admin 5174, public 5175, api 8787) + ambient-scribe with a fake mic
pnpm test:safety # safety library + T-008 locked tests with coverage (fails under 95% branches)
pnpm test:db     # Postgres 16 RLS/isolation tests (needs the dev compose stack, below)
```
One line: `pnpm format:check && pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`, then `pnpm test:db` with Postgres up.

## Local Postgres + Redis (dev only)
Needs Docker with `docker compose`. Services bind to 127.0.0.1 only. The credentials in `docker-compose.dev.yml` are non-secret placeholders for a throwaway local DB.
```bash
docker compose -f docker-compose.dev.yml up -d --wait   # Postgres 16 :5432, Redis :6379, Upstash-style REST proxy :8079
docker compose -f docker-compose.dev.yml ps             # all should say (healthy)
docker compose -f docker-compose.dev.yml down -v        # stop and wipe data
```
Dev URLs: control plane `postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev`, shared patient DB `postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5434/clinic_os_patients` (D-024, T-018), `redis://127.0.0.1:6379`, Upstash REST `http://127.0.0.1:8079` (token `dev_only_not_secret`). CI job `dev-services` starts the same stack, checks it is healthy, migrates + seeds both DBs, runs `pnpm test:db`, and round-trips the backup scripts for both DBs.

## Trying all of Soma on one computer (T-180)
`infra/local/try-soma.sh` starts the databases, the API and the clinic and admin sites with made-up people, prints the addresses and the sign-in codes, and runs the every-minute jobs. Ctrl+C stops it, `--wipe` deletes what was entered. Use it for Razorpay's test keys: the live site refuses them, and the test site's Worker can't reach its database (L-161). Razorpay's webhook can't reach it; Soma asks Razorpay by itself when the owner comes back and every hour.

## Database tests (T-005, T-018)
```bash
docker compose -f docker-compose.dev.yml up -d --wait
pnpm test:db                              # vitest.db.config.ts: *.db.test.ts only
pnpm --filter @clinic-os/db migrate       # control + patient migrations to the dev DBs (idempotent)
pnpm --filter @clinic-os/db seed          # synthetic seed, both DBs
```
`pnpm test:db` drops and recreates three throwaway databases (loopback only): `clinic_os_test_control` (control plane, :5432), `clinic_os_test_patient` (shared patient DB, :5434) and `clinic_os_test_byo` (a clinic's own patient DB, on the control server). All are owned and migrated by `clinic_migrator`, a NOSUPERUSER/NOBYPASSRLS role like a managed-Postgres owner; `anon`/`authenticated` exist on the patient server to prove the Supabase hardening. Then it runs isolation on every clinic-scoped table in both patient DBs, two clinics on different patient DBs, no PHI in the control plane, mirror refresh (signature, replay, removed member, dock off), router, BYO onboarding, role escapes, audit log and schema drift. `pnpm test` skips `*.db.test.ts`. Details: `packages/db/README.md`.

## API on Cloudflare Workers (T-015)
- Dev: `pnpm --filter @clinic-os/app-api dev` (`wrangler dev`, workerd, http://127.0.0.1:8787). For DB access put `CONTROL_DATABASE_URL`, `DEFAULT_PATIENT_DATABASE_URL` (clinic_app dev URLs) and `CLINIC_DB_ENCRYPTION_KEY` (the dev placeholder from `packages/db/src/dev.ts`) in `apps/api/.dev.vars` (git-ignored).
- Bundle check (no deploy): `pnpm --filter @clinic-os/app-api build` → `apps/api/dist/`. Deploys: preview T-017, production owner-only (D-020).
- `pnpm test:db` includes `apps/api/test/workers-rls.db.test.ts`: it starts a test-only Worker in workerd and checks `withClinic` over postgres.js TCP sockets as `clinic_app`, the T-018 router inside workerd (clinic B on its own BYO DB, URL decrypted in the Worker), plus the real `createApp()` dock routes with per-request connections.
- Set `WRANGLER_SEND_METRICS=false` (L-022).
- Auth (T-009): for sign-in in dev also set `AUTH_DATABASE_URL` (clinic_auth dev URL on the control DB), `BETTER_AUTH_SECRET` (any 32+ chars locally), `BETTER_AUTH_URL=http://localhost:5173`, `APP_ENV=development`, `AUTH_OTP_PROVIDER=test`. The web dev server proxies `/api` to :8787, so cookies are same-origin. Read a sign-in code with `GET /api/auth/test-otp?recipient=<email>` (test provider only; codes are never logged).
- `pnpm test:db` also runs `apps/api/src/auth.db.test.ts` (email OTP sign-up → onboarding → reception bootstrap, admin TOTP, clinic limit, retries, no PII in logs) and the same sign-up inside workerd (`workers-rls.db.test.ts`).
- Live a1 e2e (optional, local): start the API as above against the test or dev DBs, then `E2E_LIVE_DB=1 pnpm exec playwright test apps/web/e2e/auth-onboarding.spec.ts --project=web`. CI's e2e runs the same spec with `/api` mocked. The two-account story (owner invites reception, reception adds a patient, the doctor calls them in) is `apps/web/e2e/two-accounts.spec.ts`, live only: same start, plus the seed.

## Backups (T-015)
- Scripts in `infra/backup/`, workflow `backup-check.yml`; setup and owner restore in `docs/BACKUPS.md`.
- Local round trip (needs Docker + gpg; dev stack up and migrated): run `create-backup-role.sql` in each dev DB, set a throwaway password, start a scratch Postgres on 127.0.0.1:5433, then `SOURCE_URL=<backup_reader URL> COUNT_URL=<dev URL> RESTORE_ADMIN_URL=<scratch URL> infra/backup/ci-roundtrip.sh` (exactly what CI's `dev-services` job does).

## Other commands
- `pnpm evals`: scribe eval gate (evals/README.md). Required for scribe changes: 0% hallucinated doses, ≥ 92% drug F1.
- `pnpm dock:new <id> [--name "..."] [--tier shell] [--description "..."]`: dock generator (T-006, tools/create-dock/README.md). Then `pnpm install`.
- `pnpm dock:registry`: regenerate apps/api/src/docks.gen.ts + apps/web/src/docks.gen.ts (after a rebase brings in another dock).
- `pnpm lint:manifests`: tools/manifest-lint alone (manifests, dk_ tables + RLS, isolation tests, stale registries, `plan ===` scan).
- `pnpm format` / `pnpm format:check`: Prettier (not a CI gate yet).
- Run one app: `pnpm --filter @clinic-os/app-web dev` (or `app-admin`, `app-public`, `app-api`).
- Build a Pages app: `pnpm --filter @clinic-os/app-web build` → `apps/web/dist/`.

## Notes
- E2E starts the dev servers itself. Locally it reuses a server already on the port (L-013); in CI it always starts fresh.
- The API smoke test runs the Worker under `wrangler dev` (workerd), the same runtime as Cloudflare.
- Synthetic data only in tests and fixtures. No PII in test names.
