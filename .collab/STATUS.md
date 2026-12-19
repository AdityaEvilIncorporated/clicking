# Status: keep this true (update it in the same PR as the change)
updated: 2026-12-19 by HQ (kit only, no code yet)

## Environment (pinned; T-001 fills in exact versions)
| Tool | Version | Notes |
|---|---|---|
| Node | 20 LTS or newer (exact in .nvmrc) | |
| pnpm | exact in packageManager | lockfile committed |
| TypeScript | exact | strict |
| Playwright | exact x.y.z, no ^ | `pnpm exec playwright install --with-deps chromium` |
| Supabase CLI | exact | local DB for tests |
| Wrangler | exact | Cloudflare |

## Commands (T-001 fills these in docs/TESTING.md)
- install: `pnpm install --frozen-lockfile`
- test (full): `pnpm test` · typecheck: `pnpm typecheck` · lint: `pnpm lint` · e2e: `pnpm e2e` · evals: `pnpm evals`

## Features
| Feature | State | Last verified | By | Notes |
|---|---|---|---|---|
| Monorepo + CI | UNTESTED | — | — | T-001 |

## Environments
| Env | URL | Branch | State |
|---|---|---|---|
| local | — | dev | — |
| preview (CF Pages) | — | dev | not set up |
| production | — | main | not set up |

## Known broken right now
(none)
