# Status: keep this true (update it in the same PR as the change)
updated: 2026-12-20 by HQ (plan v4: hybrid DB topology, AI residency guard, D-023 to D-028)

## Environment (pinned)
| Tool | Version | Notes |
|---|---|---|
| Node | 22.23.5 | `.nvmrc`; `engines` >=22.23.5 <23 |
| pnpm | 10.28.0 | `packageManager`; one root `pnpm-lock.yaml` |
| TypeScript | 6.0.3 | strict + noUncheckedIndexedAccess + exactOptionalPropertyTypes (`packages/config/tsconfig.base.json`). Not 7.x: typescript-eslint 8.76 needs <6.1 |
| ESLint | 10.17.0 | flat config from `packages/config/eslint`, typescript-eslint 8.76.0, rule `clinic-os/dock-isolation` |
| Prettier | 3.10.3 | config `@clinic-os/config/prettier`; not a CI gate yet |
| Vitest | 5.1.2 | one root run (`vitest.config.ts`), includes `tests/locked/**`. `@vitest/coverage-v8` 5.1.2 for `pnpm test:safety` (≥ 95% branches on packages/safety, CI step) |
| Playwright | 1.63.0 (exact) | `pnpm exec playwright install --with-deps chromium` |
| Vite / React | 8.4.4 / 19.3.1 | apps web, admin, public (static build → Cloudflare Pages) |
| Hono | 5.0.3 | apps/api on Node via `@hono/node-server` 2.1.13 |
| API build | esbuild 0.28.2 / tsx 4.23.16 | `build` bundles `apps/api/dist/server.js` (no runtime node_modules); `dev` = `tsx watch` |
| Wrangler | removed | not in the lockfile. Re-add only if a frontend needs it for Pages deploys |
| Docker + docker compose | verified with Docker 29.9 / Compose v5.7 | `docker-compose.dev.yml`: `postgres:16.11-alpine` + `redis:7.4-alpine`, 127.0.0.1 only. API image: `apps/api/Dockerfile` (`node:22.23.5-bookworm-slim`, multi-stage, multi-arch) |
| Drizzle ORM / postgres.js | 0.45.4 / 3.4.11 (exact) | packages/db. Migrations are plain SQL (`packages/db/migrations`), no drizzle-kit (T-005 report). postgres.js 4.x not adopted yet |
| Prod stack images (T-013) | exact | `postgres:16.16-bookworm` + WAL-G v3.0.11 (sha256-pinned), `edoburu/pgbouncer:v1.26.2-p0`, `redis:7.4.12-alpine`, `cloudflare/cloudflared:2026.12.2`; CI-only `rclone/rclone:1.76.1` (fake S3), `koalaman/shellcheck:v0.10.0`. All arm64 + amd64 |
| Zod | 4.6.7 (exact) | `@clinic-os/schemas`, and `@clinic-os/evals` (gold-case format) |
| tsx | 4.23.16 (exact) | runs `evals/src/cli.ts` (Node can't load the extensionless TS imports, L-021) |
| Tailwind CSS | 3.4.19 | PostCSS 8.5.35 + Autoprefixer 10.7.1; shared preset in `packages/ui/tailwind.config.ts` |
| lucide-react | 1.94.0 | Bundled offline-safe SVG icons (zero Material Symbols CDN) |
| @fontsource/* | 5.3.2 | Self-hosted `inter` + `source-code-pro` (Latin), lazy `noto-sans-devanagari` |

## Commands (exact list in docs/TESTING.md)
- install: `pnpm install --frozen-lockfile`
- full: `pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`
- DB: `docker compose -f docker-compose.dev.yml up -d --wait && pnpm test:db` (recreates `clinic_os_test`); `pnpm --filter @clinic-os/db migrate|seed|dev-roles`
- safety coverage: `pnpm test:safety` · drug master sample import: `pnpm --filter @clinic-os/drug-import run import`
- evals: `pnpm evals` (gold check + gate self-test + mock adapter; live: `--adapter vertex`, manual, see evals/README.md) · docks: `pnpm dock:new <id>` then `pnpm install`; `pnpm dock:registry`; `pnpm lint:manifests` (in `pnpm lint`); `pnpm dock:matrix` (in `pnpm test`, own CI step)

## Features
| Feature | State | Last verified | By | Notes |
|---|---|---|---|---|
| Monorepo + CI | WORKS (local + CI green on PR #1) | 2026-12-19 | CC | typecheck, lint + dock-isolation fixture test, 14 unit tests, 4 e2e smoke tests pass locally |
| Zod contracts (`@clinic-os/schemas`) | WORKS (merged, PR #2) | 2026-12-20 | CC | 77 tests; RxDraft vs ApprovableRx null-dose gate, outbox events, dock manifest, entitlements |
| Scribe eval harness (`evals/`) | WORKS (merged, PR #6) | 2026-12-20 | CC | 50 synthetic cases, 86 medicines; mock: F1 99.42%, 0% hallucinated doses; self-test proves gate fails; CI job `.github/workflows/evals.yml` on scribe paths. Vertex adapter UNTESTED live (needs owner's Vertex project) |
| Apps hello pages (web, admin, public) | WORKS (local) | 2026-12-19 | CC | not deployed; Cloudflare not set up |
| Node API (`GET /`, `/health`) + Docker image | WORKS (merged, PR #7) | 2026-12-20 | CC | e2e runs the built bundle on Node; image built and `/health` healthy as non-root `node` user on amd64. arm64 build not run yet (no native deps) |
| Local Postgres 16 + Redis (`docker-compose.dev.yml`) | WORKS (merged, PR #7) | 2026-12-20 | CC | `up -d --wait` → both healthy; CI job `dev-services` checks it. Dev-only placeholder credentials |
| `@clinic-os/db` schema + RLS | WORKS (merged, PR #9; CI job) | 2026-12-20 | CC | 23 tables (MASTER-PLAN §7), RLS forced on all, roles clinic_app/clinic_auth/clinic_security + clinic_outbox (T-006, 0005), `withClinic`, `has_dock()`, `app.enable_dock_rls()`, append-only audit_logs/consents, approved-Rx null-dose CHECK. 161 DB tests (`pnpm test:db`) + 17 unit. Prod role logins + migrate step merged in T-013 (`infra/oracle-docker/scripts/sync-roles.sh`, `migrate.sh`) |
| Dock framework (`@clinic-os/dock-sdk`, station ports, `pnpm dock:new`, manifest-lint, dock matrix) | WORKS (merged, PR #17) | 2026-12-20 | CC | six ports: requireDock/checkMeter (Hono), DockRoute/DockSlot (React.lazy), capability registry, event_outbox publish + dispatcher as `clinic_outbox`, settings + meters, DB entitlements via has_dock(). Sample `hello-dock` (generated): route 403 without the entitlement, page chunk only loads when on (unit, matrix, e2e, vite build chunk). Dock migrations apply after core (`migrateAll`). Not wired yet: real auth (T-009 sets `c.var.clinic`), `/api/docks` in the web app (uses dev-only `?docks=`), dispatcher runtime (no worker/cron yet) |
| Drug master + matcher + safety checks (T-008) | WORKS (merged, PR #15) | 2026-12-20 | CC | `@clinic-os/safety` `runSafetyChecks` (allergy, duplicate salt, Schedule H1/X, max daily dose, paediatric weight): pure TS, locked tests pass, 100% branch coverage. Migration 0005: `salts`, `allergy_groups`, `doctor_formulary` (RLS), ingredients/classes/matcher keys on `drugs_master`. `matchDrug` (formulary → exact → pg_trgm → dmetaphone + aliases), `addCustomBrand`, `loadSafetyRules` in `@clinic-os/db`. `pnpm --filter @clinic-os/drug-import run import` loads **synthetic sample** CSVs only; real CDCI file + pharmacist-reviewed brand CSV and max-dose table still needed (owner). No HTTP route yet (needs T-009 auth) |
| `packages/ui` kit + `apps/web` `/ui-kit` (s1) | WORKS (merged, PR #8) | 2026-12-20 | AGY | locked Stitch tokens, verbatim `motion.css`, 14 motion/skeleton/edge components, self-hosted fonts, 0 CLS & reduced-motion verified in Chromium |
| Prod stack `infra/oracle-docker` (compose, bootstrap, runbook, backups) | SUPERSEDED (D-023; T-015 removes it) | 2026-12-20 | CC | `scripts/ci-check.sh` passes on amd64 + arm64 image build in CI: all healthy, no published ports, backend internal, T-005 migrations, clinic_app/clinic_auth via PgBouncer with SET LOCAL, Redis auth, WAL-G encrypted backups + restore drill PASS. UNTESTED on real Oracle VM/R2/Tunnel (awaits owner accounts) |

## Environments
| Env | URL | Branch | State |
|---|---|---|---|
| local | web :5173, admin :5174, public :5175, api :8787 (Node), Postgres 127.0.0.1:5432, Redis 127.0.0.1:6379 | dev | works |
| preview | CF Pages + Workers `preview`; DB = Aiven Free `cos-db-preview` (Asia Pacific, synthetic data only) | dev | not set up (T-015, T-017; waits for owner accounts) |
| production | CF Pages + Workers `production`; DBs = Supabase Free Mumbai `cos-control` (control plane) + `cos-patients` (shared patient DB); GCS asia-south1 | main | not set up; deploy is owner-only (D-020) |

## Known broken right now
(none)
