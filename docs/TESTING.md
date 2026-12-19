# Testing

Run everything from the repo root (L-003). One root lockfile (L-002).

## Setup (once per clone)
```bash
nvm use                                   # Node from .nvmrc (22.23.5)
corepack enable                           # pnpm from package.json "packageManager" (10.28.0)
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps chromium   # matches pinned @playwright/test (L-001)
```

## Full suite (what CI runs, in order)
```bash
pnpm typecheck   # tsc strict: root configs + every workspace package
pnpm lint        # eslint . (incl. clinic-os/dock-isolation) + the rule's fixture test + manifest-lint
pnpm test        # vitest run: all *.test.ts(x) under apps/ packages/ docks/ tools/ evals/ + tests/locked/
pnpm dock:matrix # dock combinations (all on, all off, each alone); also part of pnpm test
pnpm e2e         # playwright: one smoke test per app (web 5173, admin 5174, public 5175, api 8787)
pnpm test:safety # safety library + T-008 locked tests with coverage (fails under 95% branches)
pnpm test:db     # Postgres 16 RLS/isolation tests (needs the dev compose stack, below)
```
One line: `pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`, then `pnpm test:db` with Postgres up.

## Local Postgres + Redis (dev only)
Needs Docker with `docker compose`. Services bind to 127.0.0.1 only. The credentials in `docker-compose.dev.yml` are non-secret placeholders for a throwaway local DB.
```bash
docker compose -f docker-compose.dev.yml up -d --wait   # Postgres 16 :5432, Redis :6379, Upstash-style REST proxy :8079
docker compose -f docker-compose.dev.yml ps             # all should say (healthy)
docker compose -f docker-compose.dev.yml down -v        # stop and wipe data
```
Dev URLs: `postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev`, `redis://127.0.0.1:6379`, Upstash REST `http://127.0.0.1:8079` (token `dev_only_not_secret`). CI job `dev-services` starts the same stack, checks it is healthy, migrates + seeds, runs `pnpm test:db`, and round-trips the backup scripts.

## Database tests (T-005)
```bash
docker compose -f docker-compose.dev.yml up -d --wait
pnpm test:db                              # vitest.db.config.ts: *.db.test.ts only
pnpm --filter @clinic-os/db migrate       # apply migrations to clinic_os_dev (idempotent)
pnpm --filter @clinic-os/db seed          # synthetic seed
```
`pnpm test:db` drops and recreates the throwaway `clinic_os_test` database (loopback only), applies every migration (core, then each dock's `docks/<id>/db/migrations`), gives `clinic_app`/`clinic_auth`/`clinic_outbox` the dev placeholder login, then runs the cross-clinic isolation, role-escape, has_dock, audit-log and schema-drift tests. `pnpm test` skips `*.db.test.ts`. Details: `packages/db/README.md`.

## API on Cloudflare Workers (T-015)
- Dev: `pnpm --filter @clinic-os/app-api dev` (`wrangler dev`, workerd, http://127.0.0.1:8787). For DB access put `DATABASE_URL=<clinic_app dev URL>` in `apps/api/.dev.vars` (git-ignored).
- Bundle check (no deploy): `pnpm --filter @clinic-os/app-api build` → `apps/api/dist/`. Deploys: preview T-017, production owner-only (D-020).
- `pnpm test:db` includes `apps/api/test/workers-rls.db.test.ts`: it starts a test-only Worker in workerd and checks `withClinic` over postgres.js TCP sockets as `clinic_app`, plus the real `createApp()` dock routes with a per-request connection.
- Set `WRANGLER_SEND_METRICS=false` (L-022).

## Backups (T-015)
- Scripts in `infra/backup/`, workflows `db-backup.yml` and `keepalive.yml`; setup and owner restore in `docs/BACKUPS.md`.
- Local round trip (needs Docker + gpg; dev stack up and migrated): run `create-backup-role.sql` in the dev DB, set a throwaway password, start a scratch Postgres on 127.0.0.1:5433, then `SOURCE_URL=<backup_reader URL> COUNT_URL=<dev URL> RESTORE_ADMIN_URL=<scratch URL> infra/backup/ci-roundtrip.sh` (exactly what CI's `dev-services` job does).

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
