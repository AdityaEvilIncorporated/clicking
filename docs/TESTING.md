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
docker compose -f docker-compose.dev.yml up -d --wait   # Postgres 16 on 127.0.0.1:5432, Redis on 127.0.0.1:6379
docker compose -f docker-compose.dev.yml ps             # both should say (healthy)
docker compose -f docker-compose.dev.yml down -v        # stop and wipe data
```
Dev URLs: `postgres://clinic_dev:dev_only_not_secret@127.0.0.1:5432/clinic_os_dev`, `redis://127.0.0.1:6379`. CI job `dev-services` starts the same stack, checks both are healthy, migrates + seeds, and runs `pnpm test:db`.

## Database tests (T-005)
```bash
docker compose -f docker-compose.dev.yml up -d --wait
pnpm test:db                              # vitest.db.config.ts: *.db.test.ts only
pnpm --filter @clinic-os/db migrate       # apply migrations to clinic_os_dev (idempotent)
pnpm --filter @clinic-os/db seed          # synthetic seed
```
`pnpm test:db` drops and recreates the throwaway `clinic_os_test` database (loopback only), applies every migration (core, then each dock's `docks/<id>/db/migrations`), gives `clinic_app`/`clinic_auth`/`clinic_outbox` the dev placeholder login, then runs the cross-clinic isolation, role-escape, has_dock, audit-log and schema-drift tests. `pnpm test` skips `*.db.test.ts`. Details: `packages/db/README.md`.

## API on Node / Docker
- Dev with reload: `pnpm --filter @clinic-os/app-api dev` (tsx, http://127.0.0.1:8787).
- Production bundle: `pnpm --filter @clinic-os/app-api build && pnpm --filter @clinic-os/app-api start`.
- Image (multi-arch, from repo root): `docker build -f apps/api/Dockerfile -t clinic-os-api .` then `docker run --rm -p 127.0.0.1:8787:8787 clinic-os-api`. For Oracle A1: `docker buildx build --platform linux/arm64 -f apps/api/Dockerfile .`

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
- The API smoke test builds the API bundle (esbuild) and runs it on Node (`@hono/node-server`), the same file the Docker image runs.
- Synthetic data only in tests and fixtures. No PII in test names.
