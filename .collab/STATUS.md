# Status: keep this true (update it in the same PR as the change)
updated: 2026-12-20 00:31 IST by CC (rebased on plan v2; T-007 PR: eval harness and CI gate)

## Environment (pinned)
| Tool | Version | Notes |
|---|---|---|
| Node | 22.23.5 | `.nvmrc`; `engines` >=22.23.5 <23 |
| pnpm | 10.28.0 | `packageManager`; one root `pnpm-lock.yaml` |
| TypeScript | 6.0.3 | strict + noUncheckedIndexedAccess + exactOptionalPropertyTypes (`packages/config/tsconfig.base.json`). Not 7.x: typescript-eslint 8.76 needs <6.1 |
| ESLint | 10.17.0 | flat config from `packages/config/eslint`, typescript-eslint 8.76.0, rule `clinic-os/dock-isolation` |
| Prettier | 3.10.3 | config `@clinic-os/config/prettier`; not a CI gate yet |
| Vitest | 5.1.2 | one root run (`vitest.config.ts`) |
| Playwright | 1.63.0 (exact) | `pnpm exec playwright install --with-deps chromium` |
| Vite / React | 8.4.4 / 19.3.1 | apps web, admin, public (static build → Cloudflare Pages) |
| Hono | 5.0.3 | apps/api on Workers |
| Wrangler | 4.176.0 | today: `wrangler dev` for local API + e2e. Plan v2 (D-010): Pages deploys only; API moves to Node/Docker in T-001b |
| Docker + docker compose | exact (T-001b) | local Postgres 16 + Redis for tests (`docker-compose.dev.yml`, `infra/oracle-docker`) |
| Drizzle Kit | exact (T-005) | migrations in packages/db |
| Zod | 4.6.7 (exact) | `@clinic-os/schemas`, and `@clinic-os/evals` (gold-case format) |
| tsx | 4.23.16 (exact) | runs `evals/src/cli.ts` (Node can't load the extensionless TS imports, L-021) |

## Commands (exact list in docs/TESTING.md)
- install: `pnpm install --frozen-lockfile`
- full: `pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`
- evals: `pnpm evals` (gold check + gate self-test + mock adapter; live: `--adapter vertex`, manual, see evals/README.md) · dock generator: `pnpm dock:new <id>` (stub until T-006, exits 1)

## Features
| Feature | State | Last verified | By | Notes |
|---|---|---|---|---|
| Monorepo + CI | WORKS (local + CI green on PR #1) | 2026-12-19 | CC | typecheck, lint + dock-isolation fixture test, 14 unit tests, 4 e2e smoke tests pass locally |
| Zod contracts (`@clinic-os/schemas`) | WORKS (local, PR open) | 2026-12-20 | CC | 77 tests; RxDraft vs ApprovableRx null-dose gate, outbox events, dock manifest, entitlements |
| Scribe eval harness (`evals/`) | WORKS (local, PR open) | 2026-12-20 | CC | 50 synthetic cases, 86 medicines; mock: F1 99.42%, 0% hallucinated doses; self-test proves gate fails; CI job `.github/workflows/evals.yml` on scribe paths. Vertex adapter UNTESTED live (needs owner's Vertex project) |
| Apps hello pages (web, admin, public, api) | WORKS (local) | 2026-12-19 | CC | not deployed; Cloudflare not set up |

## Environments
| Env | URL | Branch | State |
|---|---|---|---|
| local | web :5173, admin :5174, public :5175, api :8787 | dev | works |
| preview (CF Pages + Oracle API) | — | dev | not set up |
| production | — | main | not set up |

## Known broken right now
(none)
