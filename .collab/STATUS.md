# Status: keep this true (update it in the same PR as the change)
updated: 2026-12-20 12:28 IST by CC (T-020 ambient-scribe capture, PR open)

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
| Hono | 5.0.3 | apps/api on Cloudflare Workers (T-015) |
| Wrangler / workerd | 4.176.0 / 1.20261216.1 (exact) | apps/api `wrangler.jsonc`: compat date 2026-12-01, `nodejs_compat`, placement `aws:ap-south-1`. `dev` = `wrangler dev` :8787, `build` = `wrangler deploy --dry-run --outdir dist` (no deploy). `workerd` in `onlyBuiltDependencies` |
| @cloudflare/workers-types | 5.20261217.1 (exact) | apps/api `tsconfig.json`; e2e/tests use `tsconfig.node.json` |
| Docker + docker compose | verified with Docker 29.9 / Compose v5.7 | `docker-compose.dev.yml`: `postgres:16.11-alpine` ×2 (control :5432, patient :5434, T-018) + `redis:7.4-alpine` + `hiett/serverless-redis-http:0.0.10` (Upstash-compatible REST on :8079, arm64+amd64), 127.0.0.1 only. No API image any more (Workers) |
| Drizzle ORM / postgres.js | 0.45.4 / 3.4.11 (exact) | packages/db. Migrations are plain SQL (`packages/db/migrations`), no drizzle-kit (T-005 report). postgres.js 4.x (4.3.0) not adopted yet. On Workers postgres.js uses its `workerd` build (`cloudflare:sockets`); direct TCP, no Hyperdrive (T-015) |
| Backups (T-015) | exact | `infra/backup/*.sh` run `pg_dump`/`pg_restore` in `postgres:16.11-alpine`, gpg AES-256 (runner's gpg); `google-github-actions/auth@v3` + `setup-gcloud@v3`; CI `koalaman/shellcheck:v0.10.0` |
| Zod | 4.6.7 (exact) | `@clinic-os/schemas`, and `@clinic-os/evals` (gold-case format) |
| tsx | 4.23.16 (exact) | runs `evals/src/cli.ts` (Node can't load the extensionless TS imports, L-021) |
| Tailwind CSS | 3.4.19 | PostCSS 8.5.35 + Autoprefixer 10.7.1; shared preset in `packages/ui/tailwind.config.ts` |
| lucide-react | 1.94.0 | Bundled offline-safe SVG icons (zero Material Symbols CDN) |
| @fontsource/* | 5.3.2 | Self-hosted `inter` + `source-code-pro` (Latin), lazy `noto-sans-devanagari` |

## Commands (exact list in docs/TESTING.md)
- install: `pnpm install --frozen-lockfile`
- full: `pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`
- DB: `docker compose -f docker-compose.dev.yml up -d --wait && pnpm test:db` (recreates `clinic_os_test_control`, `_patient`, `_byo`, migrated by a non-superuser); `pnpm --filter @clinic-os/db migrate|seed|dev-roles [all|control|patient]`
- safety coverage: `pnpm test:safety` · drug master sample import: `pnpm --filter @clinic-os/drug-import run import`
- evals: `pnpm evals` (gold check + gate self-test + mock adapter; live: `--adapter vertex`, manual, see evals/README.md) · docks: `pnpm dock:new <id>` then `pnpm install`; `pnpm dock:registry`; `pnpm lint:manifests` (in `pnpm lint`); `pnpm dock:matrix` (in `pnpm test`, own CI step)

## Features
| Feature | State | Last verified | By | Notes |
|---|---|---|---|---|
| Monorepo + CI | WORKS (local + CI green on PR #1) | 2026-12-19 | CC | typecheck, lint + dock-isolation fixture test, 14 unit tests, 4 e2e smoke tests pass locally |
| Zod contracts (`@clinic-os/schemas`) | WORKS (merged, PR #2) | 2026-12-20 | CC | 77 tests; RxDraft vs ApprovableRx null-dose gate, outbox events, dock manifest, entitlements |
| Scribe eval harness (`evals/`) | WORKS (merged, PR #6) | 2026-12-20 | CC | 50 synthetic cases, 86 medicines; mock: F1 99.42%, 0% hallucinated doses; self-test proves gate fails; CI job `.github/workflows/evals.yml` on scribe paths. Vertex adapter UNTESTED live (needs owner's Vertex project) |
| ASR/LLM bake-off harness (`evals/bakeoff/`, T-012 prep) | WORKS (offline harness + recorder; live run awaits owner Vertex project) | 2026-12-20 | AGY | India-only egress guard (`asia-south1`, `centralindia`, `ap-south-1/2`), `VertexAudioAdapter` + `--verify-vertex`, `AzureBedrockFallbackAdapter` (SigV4), Opus 24 kbps local recorder (`evals/bakeoff/recorder/index.html`), 6 unit tests, `docs/benchmarks/asr-llm-bakeoff.md`. Live model-ID check & 30-clip run UNTESTED until owner sets up GCP Vertex |
| AI residency guard + provider factory (`@clinic-os/station/ai`, `@clinic-os/station/egress`, T-019) | WORKS (unit, fake fetch) | 2026-12-20 | CC | `AI_MODE` mock/dev_synthetic/vertex_mumbai (Zod, default mock, unknown throws); dev key throws under vertex_mumbai; `createScribeProvider` → `transcribe(bytes, mime)`, `extract(transcript)` → RxDraft (generic_salt forced null), `extractFromAudio` on Vertex/Gemini. Adapters: Vertex asia-south1 generateContent (token from GCP_SA_KEY_JSON or GCP_ACCESS_TOKEN), Azure centralindia gpt-4o-transcribe + Bedrock India `in.anthropic.claude-*` (Web Crypto SigV4, AWS test vectors pass), Gemini dev, mock. Egress fetch wrapper: strict India allowlist in vertex_mumbai. fetch + Web Crypto only; bundles platform-neutral. 110 tests incl. no-PII. UNTESTED live (no accounts); not yet wired into apps/api (T-021) |
| Apps hello pages (web, admin, public) | WORKS (local) | 2026-12-19 | CC | not deployed; Cloudflare not set up |
| API on Cloudflare Workers (`GET /`, `/health`, `withRequestDb`) | WORKS (local workerd) | 2026-12-20 | CC | T-015. e2e runs it under `wrangler dev`; `pnpm test:db` runs a test-only Worker that checks `withClinic` over postgres.js TCP sockets as clinic_app (rows scoped, no leak after tx). NOT deployed (preview T-017; prod owner-only) |
| `@clinic-os/station/storage` (interface + GCS asia-south1 + memory) | WORKS (unit) | 2026-12-20 | CC | T-015. fetch + Web Crypto, no SDK; refuses a bucket outside ASIA-SOUTH1. Tested against a fake GCS JSON API; UNTESTED against real GCS (no bucket yet) |
| `@clinic-os/station/realtime` Redis client (Upstash REST + memory) | WORKS (unit + real Redis via REST proxy) | 2026-12-20 | CC | T-015. Fan-out design is T-016. UNTESTED against real Upstash (no account yet) |
| Local Postgres 16 + Redis + REST proxy (`docker-compose.dev.yml`) | WORKS | 2026-12-20 | CC | `up -d --wait` → all healthy; CI job `dev-services` checks it. Dev-only placeholder credentials |
| `@clinic-os/db` schema + RLS | WORKS (merged, PR #9; CI job) | 2026-12-20 | CC | 23 tables (MASTER-PLAN §7), RLS forced on all, roles clinic_app/clinic_auth/clinic_security + clinic_outbox (T-006, 0005), `withClinic`, `has_dock()`, `app.enable_dock_rls()`, append-only audit_logs/consents, approved-Rx null-dose CHECK. 161 DB tests (`pnpm test:db`) + 17 unit. Prod role logins/migrate scripts went with infra/oracle-docker (T-015); redo for the managed DB in T-017 |
| Control plane + per-clinic patient DB router (T-018, D-024) | WORKS (merged, PR #23; CI job) | 2026-12-20 | CC | Two migration sets (control: zero PHI; patient: clinical + drug master + dk_*). `getClinicDb`/`createClinicDbRouter` (LRU pools, membership + mirror freshness check), AES-256-GCM BYO URLs, HMAC-signed mirror refresh (clinic_members_cache, clinic_docks_cache), BYO onboarding check, Supabase hardening, non-superuser migrations. API Worker env: CONTROL_DATABASE_URL, DEFAULT_PATIENT_DATABASE_URL, CLINIC_DB_ENCRYPTION_KEY. Background sync has no cron runtime yet. UNTESTED on real Supabase |
| Dock framework (`@clinic-os/dock-sdk`, station ports, `pnpm dock:new`, manifest-lint, dock matrix) | WORKS (merged, PR #17) | 2026-12-20 | CC | six ports: requireDock/checkMeter (Hono), DockRoute/DockSlot (React.lazy), capability registry, event_outbox publish + dispatcher as `clinic_outbox`, settings + meters, DB entitlements via has_dock(). Sample `hello-dock` (generated): route 403 without the entitlement, page chunk only loads when on (unit, matrix, e2e, vite build chunk). Dock migrations apply after core (`migrateAll`). Not wired yet: real auth (T-009 sets `c.var.clinic`), `/api/docks` in the web app (uses dev-only `?docks=`), dispatcher runtime (no worker/cron yet) |
| Ambient-scribe capture (`docks/ambient-scribe`, T-020) | WORKS (unit + DB + e2e with a fake mic; PR open) | 2026-12-20 | CC | Browser: MediaRecorder Opus/WebM 24 kbps mono, restarted per 10 s chunk; Silero VAD v5 (`@ricky0123/vad-web` 0.0.31 model, sha256-pinned) on onnxruntime-web 1.31.1, same-origin assets (wasm 14.8 MB, lazy), drops silent chunks, untrimmed if VAD fails; chunks AES-GCM-encrypted (per-session non-extractable key) in IndexedDB, ordered upload with backoff, resume after reload, cleared on upload/Discard/≤ 5 min after Finish. API `/api/d/ambient-scribe/encounters/:id/{chunks,finish,sessions/:sid}`: one bundle object per session in GCS asia-south1; Finish → `ScribeExtractor` (mock stub until T-021; refuses under vertex_mumbai) → immediate wipe + `audit_logs` row. Workers Cron every minute (`apps/api/src/cron.ts`) sweeps audio 3 min after Finish / idle 21 min and audits via `dk_ambient_scribe_record_sweep`. UNTESTED against real GCS; owner must add the 1-day `scribe-audio/` lifecycle rule (dock README). Not wired: real auth (T-009), consult screen (T-022), real extraction (T-021) |
| Drug master + matcher + safety checks (T-008) | WORKS (merged, PR #15) | 2026-12-20 | CC | `@clinic-os/safety` `runSafetyChecks` (allergy, duplicate salt, Schedule H1/X, max daily dose, paediatric weight): pure TS, locked tests pass, 100% branch coverage. Migration 0005: `salts`, `allergy_groups`, `doctor_formulary` (RLS), ingredients/classes/matcher keys on `drugs_master`. `matchDrug` (formulary → exact → pg_trgm → dmetaphone + aliases), `addCustomBrand`, `loadSafetyRules` in `@clinic-os/db`. `pnpm --filter @clinic-os/drug-import run import` loads **synthetic sample** CSVs only; real CDCI file + pharmacist-reviewed brand CSV and max-dose table still needed (owner). No HTTP route yet (needs T-009 auth) |
| `packages/ui` kit + `apps/web` `/ui-kit` (s1) | WORKS (merged, PR #8) | 2026-12-20 | AGY | locked Stitch tokens, verbatim `motion.css`, 14 motion/skeleton/edge components, self-hosted fonts, 0 CLS & reduced-motion verified in Chromium |
| Encrypted backups of control + patient DB (`db-backup.yml` 6-hourly + monthly restore test; `keepalive.yml` daily) | WORKS (scripts, local + CI round trip) | 2026-12-20 | CC | T-015, D-025, D-030. GPG public-key only (owner's private key offline). CI: `backup_reader` from `create-backup-role.sql` is read-only and dumps past FORCE RLS; throwaway key pair round trip restores into a fresh PG16 with identical row counts; wrong key/recipient rejected. Monthly test checks real backups' age/sha256/recipient (can't decrypt) + live round trip. `owner-restore.sh` tested (exec mode). Skips with a notice until secrets exist; schedules run only from `main`. UNTESTED against Supabase/GCS |
| ~~`infra/oracle-docker`~~ | REMOVED (T-015, D-018) | 2026-12-20 | CC | lessons kept (L-026..L-028) |

## Environments
| Env | URL | Branch | State |
|---|---|---|---|
| local | web :5173, admin :5174, public :5175, api :8787 (`wrangler dev`), Postgres control 127.0.0.1:5432 + patient 127.0.0.1:5434, Redis 127.0.0.1:6379, Upstash-style REST 127.0.0.1:8079 | dev | works |
| preview | CF Pages + Workers `preview`; DB = Aiven Free `cos-db-preview` (Asia Pacific, synthetic data only) | dev | not set up (T-015, T-017; waits for owner accounts) |
| production | CF Pages + Workers `production`; DBs = Supabase Free Mumbai `cos-control` (control plane) + `cos-patients` (shared patient DB); GCS asia-south1 | main | not set up; deploy is owner-only (D-020) |

## Regions (D-019, checked 2026-12-20 by T-015)
| Service | Region | Notes |
|---|---|---|
| Postgres (prod) | **Supabase Free, Mumbai (ap-south-1)**: `cos-control` + `cos-patients` (D-024), plain Postgres | Not provisioned yet (owner) |
| Postgres (preview) | Aiven Free `cos-db-preview`, Asia Pacific, synthetic only (D-024) | Aiven free tiers give no region choice and may move (aiven.io/docs/platform/concepts/free-plan), so never real data there |
| Redis | Upstash, Mumbai (ap-south-1), single region | Listed in Upstash regions; free-tier Mumbai to confirm at sign-up |
| Files + backups | GCS asia-south1, one bucket `GCS_BUCKET` (backups under `backups/{control,patient}/`) | Adapter and backup workflow refuse other locations |
| API compute | Cloudflare Workers, placement hint `aws:ap-south-1` | Placement hints: whether the Free plan honours them is not documented |
| AI | Vertex asia-south1; fallbacks Azure OpenAI centralindia, Bedrock ap-south-1/2 (`in.` profile) | Enforced in code by T-019 (region guards + egress allowlist); live model check T-012 |

## Known broken right now
(none)
