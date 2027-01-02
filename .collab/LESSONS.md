# Lessons: problems already hit and how to avoid them
Add-only. Check this before debugging. Format: **Symptom → Cause → Fix → Prevent**.
L-001 to L-012 come from the earlier Build Station (Dec 2026), where these problems used up most of a week's budget.

### L-001 Browser tests: "Executable doesn't exist" / browserType.launch fails
→ The `@playwright/test` version (e.g. `^1.48` resolved to 1.66) didn't match the installed browsers (1.65).
→ Pin an exact version (`"@playwright/test": "1.xx.x"`, no `^`), then run `npx playwright install --with-deps chromium` after `npm ci`.
→ Record the pinned version in STATUS.md. CI and local runs must use the same lockfile.

### L-002 `npm ci` fails: `ENOTFOUND registry.npmjs.org`
→ A sandbox or clean-room step had no network, and the test folder had its own package.json with no lockfile.
→ Keep one root `package.json` and lockfile. Tests use root dependencies. Don't use separate test-folder packages.
→ Always commit the lockfile, and make CI use `npm ci`.

### L-003 Tests can never pass: wrong relative paths
→ Tests resolved app files relative to `tests/acceptance/`, but a shared helper resolved from the repo root.
→ Resolve all paths from the repo root (`path.resolve(__dirname, '../..')` once, in one helper).
→ Every test must run from the repo root with the command in docs/TESTING.md.

### L-004 `sandbox-exec: sandbox_apply: Operation not permitted`
→ One sandbox started inside another (agy inside the station sandbox). macOS forbids nesting.
→ Don't wrap agents in extra sandboxes. Each agent uses only its own built-in sandbox.
→ No custom sandbox layers in this setup.

### L-005 A guard blocked the test writer
→ A rule meant to stop workers editing tests also blocked whoever was supposed to write the tests.
→ Every protection names exactly who may write the files it protects.
→ Locked tests are written by the orchestrator in their own PR, and workers just don't edit them (AGENTS.md).

### L-006 Agent output parse failures ("No structured output")
→ The orchestrator expected strict JSON from an agent's reply.
→ Communicate through files (`reports/`, `msgs/`), never by parsing chat output.

### L-007 Command too long (argv size)
→ A large prompt was passed as a command-line argument.
→ Pass long text through files or stdin.

### L-008 Wrong or old model names
→ Model IDs were hard-coded and went stale.
→ Don't hard-code model IDs. Use each tool's default or alias.

### L-009 `NO_COLOR` / ANSI codes broke output parsing
→ Colour codes ended up in the logs being parsed.
→ Set `CI=1` and `NO_COLOR=1` in test scripts. Parse summaries, not coloured text.

### L-010 Infra failures blamed on code, and code failures blamed on infra
→ Only the summary line was read.
→ Read each failing test's actual error. Launch, connection-refused, missing-tool and version errors are environment problems. Assertion errors are code problems.

### L-011 Quota burned by retry loops and fast escalation to bigger models
→ Automatic retries escalated Gemini → Sonnet → Opus within minutes.
→ After 3 failed full test runs, stop, write the report and message the orchestrator. No automatic model escalation.

### L-012 Fixing the factory instead of building the product
→ About 90% of a week's budget went on fixing the station, and 1 of 14 tasks merged.
→ Keep tooling minimal (git, CI, `.collab/` files). If tooling breaks twice, choose the simpler path.

### L-013 Services started twice ("Bootstrap failed: 5")
→ Something tried to start a service that was already running.
→ Make scripts idempotent: stop or check before starting.

### L-014 Secret exposed in chat
→ A dashboard token was pasted into a conversation.
→ Secrets go only in GitHub/cloud secrets or `.env`, entered by the owner. Rotate anything that leaks, at once.

### L-015 pnpm 10 skips postinstall scripts (workerd, esbuild) → `wrangler dev` / vite can break
→ pnpm 10 blocks dependency build scripts unless allowed ("Ignored build scripts: esbuild, workerd").
→ List them under `onlyBuiltDependencies` in `pnpm-workspace.yaml` (committed), not via interactive `pnpm approve-builds`.
→ When adding a dependency with a native/postinstall step, add it to that list in the same PR.

### L-016 typescript-eslint config type doesn't match ESLint 10's `ESLint` API types
→ `tseslint.config(...)` returns a ConfigArray whose `languageOptions` type lacks ESLint 10's index signature, so `new ESLint({ overrideConfig })` fails typecheck.
→ Cast at the call site (`as unknown as ESLint.Options['overrideConfig']`); runtime is identical.
→ Also: don't upgrade to TypeScript 7.x until typescript-eslint's peer range allows it (8.76 needs <6.1).

### L-017 Lint-rule fixtures must not be linted by the main `eslint .` run
→ The dock-isolation fixtures contain deliberate violations, so a plain `eslint .` would always fail.
→ They live in `packages/config/eslint/fixtures/` (ignored in the shared config) and are linted by `dock-isolation.test.ts` with `cwd` = fixture folder, so `docks/` paths resolve as in the real repo.
→ `pnpm lint` runs both. Add new fixtures there, never under the real `docks/`.

### L-018 Lint fails on test helpers: unused `_x` in rest-destructuring, `!`, dynamic `delete`
→ The shared ESLint config errors on `const { a: _a, ...rest } = obj` (no-unused-vars), non-null assertions, and `delete obj[key]` (no-dynamic-delete).
→ To test a missing key, use a helper: `Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key))`. Name fixtures as constants instead of indexing arrays with `!`.
→ Run `pnpm lint` on new test files before the full suite.

### L-019 Plan changed stack after scaffolding merged (Supabase/Workers → Postgres/Docker)
→ T-001 was built and merged on the D-002 stack hours before plan v2 (D-009/D-010). It left `supabase/`, Wrangler/Workers in apps/api, Supabase env names and `data_region: 'ap-south-1'` in schemas. No Supabase SDK or CLI had been installed.
→ Don't restart merged work: add small follow-up tasks (T-001b scaffolding, T-014 schemas) and renumber the plan pack's decisions after the newest existing D-###.
→ Before applying a plan pack, grep the repo for the old stack's names (`supabase`, `wrangler`, `workers-types`, region strings) to size the cleanup.

### L-020 Ruflo swarm does nothing in a CC cloud run
→ `ruflo swarm start` only records a plan; real workers come from `claude -p` / `hive-mind spawn --claude`, and headless Claude Code isn't signed in inside the cloud container. A plugin installed mid-run also needs a restart to load. Its hooks/MCP launcher fall back to `npx …@latest`, and `hive-mind spawn` auto-skips permissions by default.
→ NO-GO (T-002, ruflo 3.88.0 / ruflo-core 0.3.1). Use Claude Code's own subagents for in-task parallelism.
→ Re-trial only on the Mac, pinned CLI installed globally, `--no-auto-permissions`, on a branch, and check `git status` for `.claude/`, `.claude-flow/`, `.swarm/` writes.

### L-021 `node file.ts` can't run workspace TS: `ERR_MODULE_NOT_FOUND` for `./common`
→ Node 22's built-in type stripping needs explicit file extensions; the repo uses Bundler resolution with extensionless imports (`@clinic-os/schemas`).
→ Run TS CLIs with `tsx` (pinned exact in the package that needs it), e.g. `evals` → `tsx src/cli.ts`. Vitest already handles it for tests.
→ Don't add `.ts` extensions to imports to work around it; keep one resolution style.

### L-022 Cloud session: agent-proxy 403 to `workers.cloudflare.com` during `pnpm e2e`
→ Wrangler tries to send usage metrics; the cloud session's network policy blocks the host. Tests still pass.
→ Harmless. Set `WRANGLER_SEND_METRICS=false` (CI already does) to silence it.
→ Read the failing test's own error before blaming the proxy (L-010).

### L-023 `docker build` in a CC cloud container fails TLS (`SELF_SIGNED_CERT_IN_CHAIN`) when corepack/pnpm fetch
→ Cloud containers send HTTPS through an agent proxy whose CA processes inside a build container don't trust (and `127.0.0.1` proxy isn't reachable without host networking). `dockerd` isn't running by default either (start it with `sudo dockerd &`).
→ Don't change the committed Dockerfile for this. For a local test build only, use a temp copy that adds the CA after the first `WORKDIR` (`COPY --from=ca ca.crt /ca.crt` + `ENV NODE_EXTRA_CA_CERTS=/ca.crt`) and run `docker build --network host --build-context ca=<dir with ~/.ccr/ca-bundle.crt> --build-arg HTTPS_PROXY=$HTTPS_PROXY`. GitHub Actions needs none of this.
→ Also: in packages with `lib: ES2022` and no `types`, `URL` doesn't exist for tsc; use a regex or add `"types": ["node"]`. ESLint forbids `console.log` (use `process.stdout.write` for a server's start line).

### L-024 postgres.js: a `JSON.stringify`'d value bound to a jsonb parameter is stored as a JSON *string*, and "expect it to fail" tests pass for the wrong reason
→ With `sql.unsafe(text, params)` / tagged templates, postgres.js serialises jsonb parameters itself. Passing `JSON.stringify(obj)` double-encodes it: the column gets `"{\"medications\":…}"` (jsonb_typeof = string). Negative tests that only checked "insert failed" (or SQLSTATE 23514) passed because a different CHECK (`jsonb_typeof = 'object'`) fired; the positive test exposed it.
→ Pass plain objects (or `sql.json(obj)`) for jsonb parameters, never pre-stringified JSON.
→ Negative DB tests assert the specific constraint name or message (e.g. `prescriptions_approved_rx_complete`), and every negative case has a matching positive case. For RLS tests, expect SQLSTATE 42501 with otherwise-valid rows, so a constraint error can't masquerade as a denial.
### L-025 Tailwind CSS v3 PostCSS fails or emits 0 utilities when Vite runs from repo root
→ Running `vite build apps/web` from the repo root caused Tailwind to look for `tailwind.config.*` and resolve relative `content` globs against `process.cwd()` (repo root) instead of `apps/web/`, throwing `The bg-light-background class does not exist` or warning `No utility classes were detected`.
→ Pass an absolute `config` path via `fileURLToPath(new URL('./tailwind.config.ts', import.meta.url))` in `postcss.config.js`, and resolve `content` globs against `dirname(fileURLToPath(import.meta.url))` in `tailwind.config.ts`.
→ Apply the same `import.meta.url` resolution pattern in every Vite app (`apps/web`, `apps/admin`, `apps/public`) so builds behave identically from any working directory (extends L-003).

### L-026 WAL-G restore drill: Postgres refuses to replay WAL ("recovery aborted because of insufficient parameter settings")
→ The scratch restore ran with `max_connections=20`; the live server had 100. A server replaying WAL must have `max_connections`, `max_worker_processes`, `max_wal_senders`, `max_prepared_transactions`, `max_locks_per_transaction` ≥ the primary's.
→ Leave them at the defaults (or the live values) in `infra/oracle-docker/postgres/restore-drill-inner.sh` and `restore-to-live.sh`.
→ If the live server ever raises one of these, raise it in the drill in the same PR. Also: always force `archive_mode=off` in a scratch restore, or the copy can write a new timeline into the backup bucket.

### L-027 Oracle Cloud Ubuntu images: don't enable UFW
→ Oracle's docs say UFW can stop an Ubuntu instance booting: the image ships iptables rules (netfilter-persistent) that guard the boot-volume iSCSI endpoints (169.254.0.2:3260), and UFW rewrites the chains. Those stock rules already REJECT all inbound except SSH.
→ `bootstrap.sh` keeps and verifies the stock rules (fails if anything but 22 is open) instead of enabling UFW; `USE_UFW=1` only for non-Oracle images. Cloud-level deny comes from the VCN security list; containers publish no ports.
→ Don't "fix" the missing UFW. Source: docs.oracle.com/en-us/iaas/Content/Compute/References/images.htm.

### L-028 CC cloud container: `apt-get` inside `docker build` fails (deb.debian.org 403); running downloaded binaries on the host is blocked
→ The session's network policy blocks Debian mirrors, and auto mode refuses to execute a freshly downloaded release binary on the host. GitHub release downloads and Docker Hub pulls do work.
→ Fetch release binaries with BuildKit `ADD --checksum=sha256:… <url>` in a per-arch `FROM scratch` stage (`FROM walg-${TARGETARCH}`), no apt needed. Run the binary only inside the built image/container. This also works on GitHub Actions and on the A1 VM.
→ Prefer Dockerfiles with no package-manager step for infra images; pin the sha256 of every downloaded artifact.

### L-029 Drizzle `sql` template: a JS array becomes a parameter LIST, so `${arr}::text[]` breaks
→ `sql\`... ${['a','b']}::text[]\`` renders `($8, $9)::text[]` (and `()` for an empty array): "malformed array literal" or a syntax error. postgres.js tagged templates (owner-side importer) handle arrays fine; Drizzle's `tx.execute(sql\`…\`)` does not.
→ Send arrays as JSON text and unpack in SQL: `jsonb_array_elements_text(${JSON.stringify(arr)}::text::jsonb)`; jsonb values the same way with `::text::jsonb` (never a bare `::jsonb` on a stringified value, L-024).
→ Every raw Drizzle query with an array or jsonb parameter gets a DB test that reads the stored value back (`jsonb_typeof`, array contents), including the empty-array case.

### L-030 Adding a clinic-scoped table: the T-005 isolation test fails until the table is in its list and in the test world
→ `isolation.db.test.ts` checks that every table with a `clinic_id` column is in `CLINIC_TABLES`, and each case needs Clinic B rows to protect.
→ For a new clinic table: add a row per clinic in `packages/db/test/world.ts` (`makeClinic`) and a `CLINIC_TABLES` case whose `insertB` is otherwise valid, so the insert is refused with 42501, not a constraint error. Extra write rules (e.g. doctor_formulary may only point at visible drugs and member doctors) get their own tests.
→ Also add the table to `src/schema.ts` `tables`, or the drift test fails; `text[]` columns map to udt `_text` (`PgArray`).

### L-031 RLS: a SELECT policy that hides "done" rows blocks the UPDATE that marks them done
→ Symptom: `clinic_outbox` could claim an event (`FOR UPDATE SKIP LOCKED`) but `UPDATE ... SET published_at = now()` failed with "new row violates row-level security policy for table event_outbox".
→ Cause: when an UPDATE also needs SELECT rights (a WHERE clause), Postgres checks the *new* row against the SELECT policy too. `USING (published_at IS NULL)` on SELECT therefore rejects setting `published_at`.
→ Fix: keep the SELECT policy broad (`USING (true)`, payloads are ids only) and put the "undelivered only" rule on the UPDATE policy's USING. Column grants stop it rewriting payloads.
→ Prevent: for any state-machine column, test the transition itself as the narrow role, not only the reads.

### L-032 DB test that lists "every table with clinic_id" breaks when docks add dk_ tables
→ `isolation.db.test.ts` compared all `clinic_id` tables to a fixed list. Dock migrations (now applied by `migrateAll` in the test setup) and the throwaway table in `docks.db.test.ts` added `dk_*` tables, so the result depended on file order.
→ Exclude `dk\_%` from that list (each dock has its own isolation test) and add one structural test: every `dk_` table has forced RLS and exactly the `dock_isolation` policy.

### L-033 Small traps hit while building the dock SDK (T-006)
→ Hono: a sub-app route `/` mounted at `/api/d/x` answers `/api/d/x`, not `/api/d/x/` (strict trailing slash). Request the bare path in tests.
→ Strict Zod schemas (`OutboxEventSchema`) reject extra DB columns: build the object field by field from the row instead of spreading it (`attempts` broke parsing).
→ Drizzle wraps Postgres errors ("Failed query: ..."): assert on `err.cause.code` (e.g. 42501), not the message.
→ Packages that import `@clinic-os/ui` and typecheck with plain `tsc` need `packages/ui/src/css.d.ts` in their tsconfig `include` (the UI kit imports font CSS). The dock generator adds it.

### L-034 Credit-card-gated providers block a no-card founder
→ Plan v2 picked Oracle Cloud Always Free and Cloudflare R2; both need a credit card at sign-up, and R2 has no India region. The owner has no card, so a merged infra task (T-013) was thrown away.
→ Before choosing any provider, check (1) the payment methods at sign-up (UPI/prepaid vs card) and (2) whether an India region is actually offered on that tier. Record both in ACCOUNTS.md before writing tasks against it.

### L-035 Stack change to zero-card (D-018): Oracle Docker stack retired, API back on Workers
→ T-013's `infra/oracle-docker` (WAL-G, PgBouncer, cloudflared) was merged hours before plan v3 dropped Oracle (no credit card). T-015 removed it with its CI job, the API Dockerfile and the Node entry; lessons L-026..L-028 stay for any future VM.
→ The Hono app needed no changes: `app.fetch` is the Worker handler. postgres.js 3.4.x picks its `workerd` build (`cloudflare:sockets`) automatically; it needs `compatibility_flags: ["nodejs_compat"]` (it imports `node:buffer`/`node:events`).
→ Workers can't share sockets across requests: open one postgres.js client per request with `max: 1` and close it in `ctx.waitUntil(sql.end())` (`apps/api/src/db.ts`). Import `@clinic-os/db/client` (not the package root, which pulls node:fs migrations) in anything the Worker bundles (dock-sdk/server and station/server were switched in T-015); apps/api's Worker tsconfig has only workers types, so a stray Node import fails typecheck.
→ Before applying a stack change, grep for the old names (L-019) and keep vendor code behind one adapter each so the next change is one file.

### L-036 `docker run -i` inside a `while read` loop runs once and silently skips the rest
→ `docker run -i` reads the loop's stdin, so it swallowed the remaining lines of the roles file; only the first role got created and `pg_restore` failed later with "role … does not exist".
→ Give such commands `< /dev/null` (or drop `-i`) inside read loops. Same for `ssh`, `psql` without `-c`, anything that reads stdin.

### L-037 Logical backups with FORCE ROW LEVEL SECURITY and `pg_dump --schema`
→ Every table has FORCE RLS (T-005), so `pg_dump` fails for any role without BYPASSRLS, even the table owner ("query would be affected by row-level security policy"). Backups need a dedicated read-only role with BYPASSRLS + `pg_read_all_data` (Supabase documents `backup_reader`); never use clinic_app, and keep it out of the Worker.
→ `pg_dump --schema=public` emits `CREATE SCHEMA public`, so restoring into a fresh database fails with "schema public already exists": drop `public` in the scratch DB first. `--schema` also skips extensions unless named with `--extension`.
→ Roles are cluster objects, not in the dump: pre-create the owners from `pg_restore --list` (an owner-less entry ends in a space) plus every `CREATE ROLE` found in the migrations (a hardcoded list broke CI as soon as T-006 added clinic_outbox), and restore with owners kept so SECURITY DEFINER helpers stay owned by clinic_security (`--no-owner` would hand them to the restoring superuser).
→ Prove a backup by restoring it and comparing per-table row counts with the source (`infra/backup/count-rows.sh`), not by "file exists".
→ With public-key encryption (D-025) CI can't decrypt the real backups. Check those for age, sha256 and recipient (`gpg --list-packets` needs no secret key and exits non-zero, so ignore its status), and prove the pipeline with a live round trip to a throwaway key pair generated in CI (`ci-roundtrip.sh`).
→ `pg_read_all_data` only applies to a role with INHERIT; a NOINHERIT backup role silently can't read.
→ `tr -dc … < /dev/urandom | head -c N` dies with SIGPIPE under `set -o pipefail`; use `openssl rand -hex N`.

### L-038 Aiven Free fails the India residency rule (D-019)
→ Aiven's free and developer tiers give no choice of cloud or region, and Aiven may move them at any time (aiven.io/docs/platform/concepts/free-plan). So real data goes to Supabase Free Mumbai (D-024) and Aiven is preview with synthetic data only.
→ Check a provider's free-tier region terms (not just its paid region list) before writing it into a plan.

### L-039 Error messages from JSON.parse and Zod quote the text they failed on
→ Node 22's `JSON.parse` error includes a snippet of the input (`Unexpected token 'S', "SYNTH…" is not valid JSON`) and Zod issue messages can include received values. Re-throwing them, or attaching them as `cause`, puts transcript text into logs and Sentry (A1.3).
→ In the AI layer, catch and throw a fresh `AiError` with the provider id, HTTP status or schema paths only, and no `cause` (`packages/station/src/ai/draft.ts`). `no-pii.test.ts` drives every failure path with a marker string and checks errors and console output.

### L-040 SigV4 for Bedrock: the model id must be encoded twice in the canonical path
→ Bedrock model ids contain `:` (`…-v1:0`). The request URL carries `%3A`; for every non-S3 service the canonical URI encodes each segment again (`%253A`). Encoding once gives `SignatureDoesNotMatch` only for ids with reserved characters, so it hides until a versioned model is used.
→ Use `signSigV4` in `@clinic-os/station/ai` (Web Crypto, tested against the AWS test-suite vectors) rather than a hand-rolled copy.

### L-041 Small Workers/TypeScript traps in fetch wrappers
→ Store `fetch` as `(input, init) => globalThis.fetch(input, init)`, not `const f = fetch` or `obj.fetch = fetch`: an unbound `fetch` throws "Illegal invocation" on Workers.
→ `RequestInfo` is a DOM-lib type; packages typechecked with only `types: ["node"]` (evals) can't see it. Use `string | URL | Request`.
→ An egress allowlist must also stop redirects: with `redirect: 'follow'` an allowed host can bounce the request elsewhere. The guard sets `redirect: 'manual'` under vertex_mumbai.

### L-042 Migrating as a non-superuser owner (managed Postgres, T-018)
→ `ALTER FUNCTION … OWNER TO clinic_security` needs the new owner to have CREATE on the function's schema, plus SET on the role (`GRANT clinic_security TO current_user WITH SET TRUE` in PG16). Without them a non-superuser migration fails with "permission denied for schema app" although it worked as superuser.
→ FORCE RLS applies to the table owner too, so a non-superuser owner can't seed or import under it. Add a `migration_owner` policy `TO current_user` when forcing RLS (`app.force_rls()`), never BYPASSRLS.
→ Test the way production runs: `pnpm test:db` migrates as `clinic_migrator` (NOSUPERUSER, NOBYPASSRLS, CREATEROLE), not the compose superuser.
→ `infra/backup/pg-restore-check.sh` finds roles by grepping migrations for `CREATE ROLE <name>`; a `format('CREATE ROLE %I')` loop hides them and the restore fails on a missing role. Spell roles out.

### L-043 drizzle() mutates the postgres.js client you hand it
→ drizzle-orm's postgres-js driver swaps the client's json/jsonb (and date) serializers for pass-through ones, because Drizzle stringifies itself. A raw `sql.unsafe(text, [object])` on the SAME client afterwards fails with `ERR_INVALID_ARG_TYPE … Received an instance of Object/Array`. It only shows after the first drizzle() call, so tests pass alone and fail in a file.
→ Give Drizzle its own postgres() client (`createDb()` does), never wrap a raw client that other code also uses (test `Stack.orm()`, db CLI seed).

### L-044 Small traps in the DB split (T-018)
→ Drizzle wraps driver errors as "Failed query: … params: …": assert on `err.cause.code` (SQLSTATE), and never pass that message on (params can hold secrets or ciphertext).
→ `has_schema_privilege('anon', 'public', 'USAGE')` is true through PUBLIC on PG15+; check explicit ACL entries (`aclexplode(nspacl)`) to prove a hardening revoke.
→ Roles are per cluster: on a separate patient server `SET ROLE clinic_auth` fails with 22023 (no such role), not 42501. Escape tests must name roles that exist on that server.
→ `pg_dump --extension=x` with no matching extension aborts ("no matching extensions were found"); the control plane has no pg_trgm, so name `plpgsql` and `pgcrypto` too.
→ TS 6 + DOM lib: WebCrypto wants `Uint8Array<ArrayBuffer>`, not `Uint8Array<ArrayBufferLike>`. A structural `CryptoKey` type (`Awaited<ReturnType<typeof crypto.subtle.importKey>>`) typechecks under @types/node, DOM and workers-types alike.

### L-045 Better Auth throws "Drizzle schema mismatch" when two drizzle-orm copies are installed (T-009, PR 16's CI failure)
→ Symptom: `BetterAuthError: Drizzle schema mismatch` although every table and column is mapped. Station typecheck also fails with "Types have separate declarations of a private property 'shouldInlineParams'".
→ Cause: better-auth depends on kysely, and drizzle-orm has an optional kysely peer. pnpm then installs drizzle-orm twice (`…_kysely@0.29.10_…` for station/better-auth, plain for @clinic-os/db). The adapter's schema check uses `is(table, Table)` from its copy, our tables come from the other copy, so it "finds" no tables.
→ Fix: `kysely` pinned in the root devDependencies (resolve-peers-from-workspace-root), so every package resolves the same drizzle-orm. An `overrides: drizzle-orm>kysely: '-'` does NOT remove a peer.
→ Prevent: `packages/station/src/auth/auth.test.ts` asserts Better Auth's adapter and @clinic-os/db resolve the same drizzle-orm path. After adding any package that pulls in kysely, check `ls node_modules/.pnpm | grep ^drizzle-orm` shows one entry in the lockfile.

### L-046 Better Auth on a least-privilege role: INSERT names every Drizzle column, and its logger prints SQL params
→ Symptom: OTP sign-up fails with "permission denied for table users" as clinic_auth, which has column grants that exclude `is_super_admin`. Better Auth's default logger then prints the failed query with its params (the user's email) to the console.
→ Cause: Drizzle writes `DEFAULT` for unset columns, and Postgres needs INSERT privilege on every listed column. The logger is on by default at error level.
→ Fix: give Better Auth a narrower Drizzle view of the same table (`authUsers`, no `is_super_admin`) and a custom `logger` that prints a redacted first line only (`redactAuthLog`: no params, emails or digit runs). OTP sign-up stores `name: 'New user'` (full_name is NOT NULL); onboarding sets the doctor's name. (AGY hit the empty-name half of this in PR 16.)
→ Prevent: auth DB tests spy on console and fail on any email or 6-digit run.

### L-047 Better Auth's twoFactor plugin does not challenge email-OTP sign-in
→ Its after-hook only matches `/sign-in/email`, `/sign-in/username` and `/sign-in/phone-number`, so an account with TOTP on gets a full session from an email code alone.
→ Fix: `otpSignInTwoFactor()` (packages/station/src/auth/better-auth.ts) applies the same challenge to `/sign-in/email-otp` (delete the new session, store the challenge, set the signed `two_factor` cookie); `/two-factor/verify-totp` completes it. `assertSuperAdmin` also requires `two_factor_enabled`.
→ Prevent: `apps/api/src/auth.db.test.ts` signs a TOTP-enabled admin in with an email code and expects `twoFactorRedirect` and no session. Re-check on every Better Auth upgrade (it relies on the cookie name `two_factor`).
### L-048 Deterministic "was it said?" checks for Hinglish (T-021 scribe number check)
→ Tokenize letters and digits apart ("GP2" → "gp 2", "q8h" → "q 8 h"), or a brand strength glued to letters is never found in the quote and gets stripped (Glycomet GP2 → "Glycomet GP"; the row then scores as an *unprescribed* drug with doses = a hallucination in evals).
→ Hindi "do" is both 2 and the verb "give" ("Metformin de do"). Count it as 2 except after a verb stem (de, kar, likh, le …), or a model's invented "2 tablets" looks supported.
→ Read numbers only from the quote words that really occur in the matched transcript line (LCS), never from the model's quote: a model can insert "500" into an otherwise-verbatim quote and still pass a 70% overlap.
→ Measure over-nulling on the gold set (gold value present, pipeline nulled it): time-of-day cues ("raat ko", "dopahar" = OD; "subah … raat" = BD; "dard ho tab" = SOS) took it from 17 to 1 of 233 fields. Unsure → null, never keep.

### L-049 Exporting a Durable Object (`cloudflare:workers`) from `apps/api/src/index.ts` breaks Vitest in Node
→ Adding `export { ClinicRealtimeHub } from './realtime-hub'` (which imports `cloudflare:workers`) to `apps/api/src/index.ts` or using ambient `DurableObjectNamespace` in `env.ts` causes Node-based Vitest tests (`routes.test.ts`, `dock-matrix-test`) and `tsconfig.node.json` to fail with missing `DurableObjectNamespace` or `ERR_UNKNOWN_BUILTIN_MODULE: cloudflare:workers`.
→ Keep `apps/api/src/index.ts` runtime-agnostic Hono, export `ClinicRealtimeHub` from a dedicated Wrangler entrypoint `apps/api/src/worker.ts` (`"main": "src/worker.ts"` in `wrangler.jsonc`), and use structural interfaces (`DurableObjectNamespaceLike`) in `env.ts` and `@clinic-os/station/realtime`.
→ Separate Worker-only bindings (`cloudflare:workers`) from Hono app modules that are tested in Node.

### L-050 Upstash REST SSE polling in Workers hits the 50-subrequest limit; Free-tier DOs require `new_sqlite_classes`
→ Polling Upstash REST inside a Worker SSE loop consumes 1 subrequest per poll (crashing at 50 subrequests = 10–25 s with `Too many subrequests`), and legacy KV-backed Durable Objects are blocked on the Cloudflare Workers Free Plan.
→ Use a SQLite-backed Durable Object (`migrations: [{ tag: "v1", new_sqlite_classes: ["ClinicRealtimeHub"] }]`) as the primary per-clinic SSE hub (1 subrequest per publish/connect, ~3.2 ms p50), and cap `maxPolls` + send SSE `retry:` on the Upstash/Postgres polling adapters so `EventSource` reconnects cleanly with `Last-Event-ID`.
→ Benchmark Worker subrequest budgets in `wrangler dev` before selecting polling intervals.

### L-051 Preview deploy on one Aiven server cannot share one database between control and patient migrations (T-017)
→ Both `migrations/control/0003_rls.sql` and `migrations/patient/0003_rls.sql` run `CREATE FUNCTION app.force_rls(regclass)` and `app.current_clinic_id()` (reading `clinic_memberships` vs `clinic_members_cache`), so migrating both sets into `/defaultdb` fails on the second set.
→ `infra/deploy/preview-db.mjs` creates two separate databases (`cos_preview_control` and `cos_preview_patient`) on the same Aiven instance (`PREVIEW_DATABASE_URL`) before `migrate`, and rotates dedicated `clinic_app` + `clinic_auth` login passwords for the preview Worker so the admin URL never enters Worker secrets.
→ Keep control and patient schemas in separate databases even in single-server preview environments.

### L-052 `/api/docks` tests that assert `toEqual([])` break once the first `mvp`-tier dock is registered
→ `apps/api/src/docks.db.test.ts` and `apps/api/test/workers-rls.db.test.ts` asserted `enabled` equaled `[]` before override, and `['hello-dock']` after, which held only while `hello-dock` (`tier: 'shell'`) was the sole dock in `serverDocks`. Once `reception-queue` (`tier: 'mvp'`, enabled by `planMvp` in `buildWorld`) was registered, `/api/docks` returned `['reception-queue']` and both tests failed.
→ Assert `not.toContain('hello-dock')` before the override and `toContain('hello-dock')` after, instead of hard-coding an exact array on `serverDocks`.
→ Never hard-code exact `/api/docks` arrays in tests using `buildWorld` + `serverDocks` as new `mvp` docks are added.

### L-053 `manifest.name` containing `&` fails `dock-matrix-test` HTML substring assertion
→ `react-dom/static` `prerender()` HTML-escapes `&` in `LockedFeatureCard` (`Billing & Day Close is not active` → `Billing &amp; Day Close is not active`), so `tools/dock-matrix-test/matrix.test.tsx`'s `expect(out).toContain(\`${d.manifest.name} is not active\`)` failed.
→ Keep `manifest.name` free of `&` (e.g. `Fee Tally` instead of `Billing & Day Close`), while using full titles in page headings and route `title` fields.
→ Avoid HTML-sensitive characters (`&`, `<`, `>`) in dock `manifest.name`.

### L-054 `gemini_dev` in `createScribeProvider` requires `VERTEX_MODEL_ID` and clip starter JSONs must match `RxDraftSchema` (T-012)
→ `packages/station/src/ai/factory.ts` reads `required(env, 'VERTEX_MODEL_ID')` for `gemini_dev` as well as `vertex`, so `AI_MODE=dev_synthetic` commands fail unless `VERTEX_MODEL_ID=gemini-2.5-flash` is set. Also, `evals/bakeoff/recorder/index.html` emitted an older `expected` draft shape (`duration_days`, `follow_up.note`) that failed `RxDraftSchema` / `AudioClipCaseSchema`.
→ Pass `VERTEX_MODEL_ID=gemini-2.5-flash` in `dev_synthetic` bake-off docs/tests, and validate `ROLEPLAY_SCENARIOS` against `RxDraftSchema` in unit tests.
→ Test both the provider env contract and the exact Zod schema on exported fixture templates.

### L-055 Write-only column grants: no upsert, and CHECKs need schema USAGE (T-029)
→ A role with `UPDATE (ciphertext)` but no `SELECT (ciphertext)` gets "permission denied" from `INSERT … ON CONFLICT DO UPDATE SET ciphertext = EXCLUDED.ciphertext`, although other SET columns work. For a role that must never read a column, overwrite with DELETE + INSERT in one transaction and grant no UPDATE (`createPostgresAudioSweeper`).
→ A CHECK constraint that calls `app.some_fn()` runs with the inserting role's rights: that role needs `USAGE ON SCHEMA app` (and EXECUTE), or every INSERT fails with 42501, which looks like an RLS denial.

### L-056 Small traps in Postgres-backed storage and backups (T-029)
→ `encode(bytea, 'base64')` wraps lines every 76 characters; strip whitespace before `atob()`. Passing bytes as base64 text + `decode(…, 'base64')` avoids driver-specific bytea handling (Node Buffer vs Workers).
→ `psql -c` does not interpolate `:'var'` variables (only scripts on stdin/`-f` do). Post-process in the shell instead.
→ `pg_dump --exclude-table-data` changes row counts, so a restore check that compares counts must know the excluded list (`BACKUP_EXCLUDE_TABLE_DATA` in `infra/backup/lib.sh`), and should assert those tables restore empty: otherwise a lost flag silently puts raw audio into 14-day backups.

### L-057 Workers Free allows 50 subrequests per invocation: one storage object per audio chunk doesn't fit
→ A 10-minute consult is ~60 ten-second chunks. Deleting them one by one (GCS has no batch call in our `ObjectStorage` port) would need 60+ subrequests in the Finish request or the cron run, over the Free plan's 50 (DB sockets, the GCS token and location check count too).
→ T-020 keeps ONE bundle object per capture session (`scribe-audio/<clinic>/<session>/a-<ms>.bin`, our own framed format of standalone WebM chunks). A chunk upload = get + put + delete-old; Finish = get + delete; the sweeper = 1 list + ~2 calls per session, capped at 15 sessions per run.
→ Before designing a per-item loop of outbound calls in a Worker (storage, AI, webhooks), count subrequests per invocation against 50.

### L-058 MediaRecorder `start(timeslice)` chunks are not standalone files
→ Only the first timeslice blob carries the WebM header; later ones are fragments of one stream. Dropping a "silent" middle chunk (VAD) or sending chunks separately breaks decoding.
→ Restart the MediaRecorder per segment (stop → new recorder on the same stream) so each 10 s chunk is a complete WebM/Opus file; the gap is a few ms. `ui/capture/recorder.ts` starts the next recorder before stopping the old one.

### L-059 Playwright: `test.use({ launchOptions })` can't go inside `test.describe`
→ "Cannot use({ launchOptions }) in a describe group, because it forces a new worker." Fake-microphone flags (`--use-fake-device-for-media-stream`, `--use-file-for-fake-audio-capture=<wav>`) are launch options.
→ One spec file per launch configuration with a top-level `test.use`, shared helpers in a non-spec module (`apps/web/e2e/scribe-harness.ts`). Workspace packages imported by a spec must be dependencies of that app (apps/web has no `hono`; the dock exports `@clinic-os/dock-ambient-scribe/testing` instead).

### L-060 Adding an `mvp`-tier dock changes `GET /api/docks` for the test clinics
→ The test world's plan includes the mvp docks, so `apps/api` DB tests that expected `enabled: []` with the real registry failed once ambient-scribe was registered.
→ Assert on the dock under test (`hello-dock` on/off) and list plan docks explicitly; expect this whenever `pnpm dock:new <id> --tier mvp` lands.

### L-061 manifest-lint vs a dock that must audit
→ `foreignInserts` refused `INSERT INTO audit_logs` in a dock migration, but the wipe sweeper's SECURITY DEFINER function has to write audit rows (A1.3). The lint now allows `audit_logs` inserts only inside a function body (`$$ … $$`); migrate-time inserts into any core table still fail (test in `tools/manifest-lint/checks.test.ts`).

### L-062 A cron's SECURITY DEFINER hook must not be executable by clinic_app
→ PR #26 first granted `dk_ambient_scribe_record_sweep` to clinic_app (the cron reused the request role), so any signed-in user of clinic A could mark clinic B's session wiped and write audit rows into B.
→ Give the background job a NOLOGIN role in the clinic_outbox pattern (no superuser/BYPASSRLS, member of nothing, only the grants it needs; here T-029's clinic_storage_sweeper gets EXECUTE on the one function), add a "caller's clinic context must match" guard inside the function, and a DB test that A is refused for B's due session with B's row unchanged. Roles created in dock migrations must also be listed in `packages/db/test/global-setup.ts` and found by `infra/backup/pg-restore-check.sh` (`docks/*/db/migrations`).

### L-063 "Audio ≤ 5 min after the last upload" needs a keepalive, not just a short idle rule
→ A pure idle rule (3.5 minutes since T-127) would wipe a paused consult. The browser pings every 60 s while the session is open; the sweeper's idle clock runs from the last chunk or keepalive (`m-alive-<ms>` marker + `last_seen_at`), with a hard 90-min cap. Trade-off: an outage > ~4 min mid-consult closes the session (browser falls back).


### L-064 Supabase `postgres` rejects `ALTER ROLE ... NOSUPERUSER` with `42501`
→ Running `infra/backup/create-backup-role.sql` in Supabase's SQL Editor failed with `42501: permission denied to alter role — Only roles with the SUPERUSER attribute may alter roles with the SUPERUSER attribute.`
→ New roles default to `NOSUPERUSER` and `NOREPLICATION`; Supabase's `postgres` is not a full `SUPERUSER`, so spelling out `NOSUPERUSER` / `NOREPLICATION` in `ALTER ROLE` is refused even when turning them off.
→ Omit `NOSUPERUSER` and `NOREPLICATION` from `ALTER ROLE backup_reader` (and keep the trailing verification `SELECT` checking `rolsuper = f`).

### L-065 Running `wrangler pages` from `apps/api/` fails because `wrangler.jsonc` is a Worker config
→ `pnpm --filter @clinic-os/app-api exec wrangler pages project create/deploy` ran with cwd `apps/api/`, where Wrangler picked up the Worker `wrangler.jsonc` (missing `pages_build_output_dir`) and failed after Cloudflare Pages project creation errored (`code: 8000000`).
→ Invoke `$PWD/apps/api/node_modules/.bin/wrangler` from inside `apps/<app>` (no Worker `wrangler.jsonc`), and support `PAGES_PROJECT_PREFIX` repo variable in case `clinic-os-{web,admin,public}` collides globally on `*.pages.dev`.

### L-066 Hono's default error handler prints the raw error, and a Drizzle error's text holds the query values (T-080)
→ An app reached through `sub.fetch()` does not inherit the outer `onError`.
→ Add `safeErrors()` and `onError(handleUnexpectedError)` to every Hono app that is fetched on its own.

### L-067 Calling `clinicDb.withClinic` or `ensureFresh` inside a control transaction waits for itself forever (T-082)
→ A request has one control-plane connection (`max: 1`).
→ Resolve the patient DB before opening the transaction (`runStaffChange` in `settings-routes.ts`).

### L-068 Better Auth's two-factor lockout covers sign-in only, not checks from an existing session (T-083)
→ A plugin can add endpoints that the guards do not know.
→ After any Better Auth plugin or upgrade, compare its endpoint list with `guards.ts`.

### L-069 A public form that looks people up by phone number leaks who attends a clinic (T-081)
→ The reply differed for known and unknown numbers.
→ Store what was typed as a request, let staff link it, and test that both cases get the same reply.

### L-070 Storage calls inside a dock transaction hang with the Postgres storage fallback (T-065)
→ `clinicTx` holds the request's only patient DB connection (`poolSize: 1`), and `createPostgresStorage` needs one too. Tests with memory storage or a bigger pool don't show it.
→ Do storage calls before or after the transaction, and test storage-backed dock routes with `createPostgresStorage` and `poolSize: 1`.

### L-071 manifest-lint refused `BEFORE UPDATE ON` in a dock's own trigger (T-051)
→ The check read "UPDATE ON" as an update of a table called "on".
→ Fixed in `tools/manifest-lint/checks.ts`: triggers are read as triggers, and one on another table is still refused. Write triggers normally.

### L-072 A numbering rule copied into several routes gave two people the same token (T-110)
→ Each copy of `max(n) + 1` drifted, and one copy without the lock breaks them all.
→ Put the rule in a database trigger and read the number back with `RETURNING`.

### L-073 Moving storage out of a transaction: check again, and never reuse a key (T-112)
→ Another request can upload, finish or wipe between the check and the save. Check again under the lock, and save only if the row still points at the object you started from.
→ Two uploads in the same millisecond got the same key. Reserve the key's time under the lock.
→ A test that throws inside a mocked storage call proves nothing where storage errors are swallowed. Count violations and assert at the end.

### L-074 Database tests share one control database (T-112)
→ `createApp` tests see AI settings left by `integrations.db.test.ts`.
→ Pass an `IntegrationRegistry` primed with `DEFAULT_SNAPSHOT`.

### L-075 A speed test was far slower than the app (T-075)
→ React's development build is several times slower. Build and preview inside the spec, and measure only built apps.
→ "webServer was not able to start" means another Vite server for the same app is running. Stop it first.

### L-076 Five PIN tries became many when they arrived together (T-088)
→ "Check, then count" lets simultaneous tries through even when the counter itself is atomic.
→ Count first under the row lock, then check, and take the try back on success.

### L-077 Patient search was slow under row security (T-099)
→ Postgres will not use a trigram index for `LIKE` as `clinic_app`: the operator is not leakproof.
→ In a SQL function, mark CTEs that clean up a parameter `MATERIALIZED`, or they run again for every row (220 ms became 54 ms).

### L-078 Day totals did not match the cash drawer (T-097)
→ Count money on the India day it moved, not on the visit's or bill's day, and take a refund off the method it was paid out by.

### L-079 Two first voice uploads at once: one failed with a 500 now and then (T-112)
→ `ON CONFLICT (id)` still raises an error when the table has a second unique key holding the same column, here `UNIQUE (clinic_id, id)`.
→ Leave the target out (`ON CONFLICT DO NOTHING`). Repeated with 16 clients: 15 errors with the target, none without.

### L-080 An admin could not record a change to their own rights (T-070)
→ Write the history row before the change, in the same transaction. Afterwards the row rules no longer allow it (`apps/api/src/admin/people.ts`).

### L-081 Traps in the Mumbai server setup (T-063)
→ A migration through a tunnel looks like `localhost`, so `packages/db` accepts its public development key silently. `migrate.sh` refuses to run without the real key.
→ A password changed in two places needs a "half done" marker, or a failed run leaves them different and the next run sees nothing wrong.
→ Workers VPC needs the tunnel on QUIC. Over HTTP/2 the tunnel looks healthy but the private route fails.

### L-082 One dock using another's action without importing it (T-115)
→ List it under `capabilities` on the dock's `api` export and run it in a savepoint, so a refusal does not undo the caller's work (`docks/reception-queue/api/visit-fee.ts`).

### L-083 A row test got a different refusal than expected (T-094)
→ A BEFORE trigger runs before the row rules, so a badly shaped row gives the trigger's error (23514), not 42501. Isolation tests must send a valid row.

### L-084 The text "123" came back from jsonb as a number (T-071)
→ Drizzle parses a jsonb string a second time when it reads it. Store an object, never a bare string.

### L-085 Recorded audio slightly shorter than the timer (T-101)
→ A new MediaRecorder hears nothing for its first 20 to 30 ms. Pieces now overlap by 100 ms. Compare the decoded length with the timer.

### L-086 An `absolute` control lands on the wrong box (T-101)
→ `soma-in` uses a transform, which makes a new containing block. Put the control outside the animated part.

### L-087 A `hidden` block still shows (T-103)
→ A Tailwind display class on the same element wins over the `hidden` attribute. Put `hidden` on a wrapper.

### L-088 GitHub's test minutes ran out (2026-12-24)
→ About 3,000 minutes in 6 days: 48% tests on pull requests, 39% the same tests again after each merge, 8% a preview deploy that was not set up. Now tests run once, on a finished pull request with code in it. Drafts, board changes and merges cost nothing. Open a pull request once and don't push small fixes one at a time.

### L-089 An in-memory event hub must number its events from the clock (T-118)
→ After a restart that starts again at 1, a returning browser misses the reload message.

### L-090 "Healthy once" is not healthy (T-118)
→ A new version must answer for some seconds without a break before it takes over.

### L-091 A speed limit measured on the development server fails on a slower machine (T-100)
→ React's development build is several times slower than the real one. Measure speed on the built app, and keep the limit.

### L-092 A catch-all browser mock of `**/api/**` breaks the page (T-072)
→ Vite serves `docks/*/api/*.ts` from paths that match it. Mock the server's own paths, or end with `route.continue()`.

### L-093 A new start date must not make old payments count again (T-073)
→ Money that covered an earlier schedule stays used. Only what was left over is carried forward.

### L-094 A switch in the control database does not reach public pages by itself (T-056)
→ The patient database's feature list is refreshed only by a signed-in clinic request. Send it as part of the change (`apps/api/src/admin/push-switches.ts`), and save nothing if it can't be sent.

### L-095 A dock's `subscriptions` never run in production (T-053)
→ Nothing delivers `event_outbox` there, so the follow-up list stayed empty while its tests passed. Read the source tables, or build the delivery first.

### L-096 Recorder pieces are whole files (T-122)
→ WebM files put one behind the other lose sound without an error. Join them with `joinWebm`.

### L-097 Don't ask the AI inside a database transaction (T-122)
→ The server ends a transaction that sits idle for 60 seconds. Ask first (`readEncounter`), then open it (`postProcess`).

### L-098 `NULL AND x` does not stop early in a row rule (T-117)
→ Postgres still runs `x`, here a scan of every membership. Wrap a level that can be NULL in `coalesce`.

### L-099 Don't read arrays with drizzle's `parsePgArray` (T-117)
→ It drops backslashes. Use the array types in `packages/db/src/client.ts`.

### L-100 One message, one transaction (T-117)
→ `readTogether` writes values into the text. Pass only checked uuids and constants from the code, never something a person typed.

### L-101 A crash loop always looks young
→ A service that restarts has a new start time, so "started a moment ago" hides a wrong token for ever. Judge by the age of the setting (the token file), as `infra/server/check.sh` does.

### L-102 Browser frame times are multiples of 16.68 ms
→ Six frames read 100.1, so a limit of exactly 100 fails now and then. Set limits between two frame counts.

### L-103 Row rules call their functions once per row (T-057, T-127)
→ Wrap a function that reads only the session: `(SELECT app.current_clinic_id())`. Postgres does not use a trigram index under a row rule, so a search needs a SECURITY DEFINER function that returns ids only.

### L-104 Readable when a feature is off needs two things (T-123)
→ `app.keep_dock_records_readable()` in the feature's migration, and the route in `readableWhenOff`. With one of the two it is empty or refused.

### L-105 Load tests need real samples (T-127)
→ Made-up bytes break the test as soon as the server starts to read them.

### L-106 A Playwright route `**/api/**` also catches the dev server's own files (T-113)
→ `docks/*/api/*.ts` match too. Let paths that don't start with `/api/` fall through.

### L-107 A new server function may lack rights only on the real server (T-057)
→ `setup.sh` takes all PUBLIC rights from the databases, so temporary tables need `GRANT TEMPORARY`. Test with the same rights taken away.

### L-108 Data loaded once at start stays empty after signing in (T-129)
→ `/api/docks` answered 401 on `/login` and was never asked again, so the front desk looked empty until a refresh. Load it again after sign-in, and test sign-in without a reload.

### L-109 `\b(mg)\b` does not match "500mg" (T-128)
→ There is no word boundary between a digit and a letter. Match the unit after the number instead.

### L-110 Green tests with a mocked server hid three broken hand-overs (T-134)
→ Vitals, the stored PDF and the patient link each worked on their own side. A flow that crosses two people needs one browser test with two accounts on the real API.

### L-111 A restore with the right row counts can still be broken (T-064)
→ `pg_dump` leaves out rights between roles and the default rights of schema `public`, so the next migration fails. Compare `pg_dump --schema-only`, `pg_auth_members` and `datacl` of both servers.

### L-112 A schedule runs on the default branch, here `dev` (T-064)
→ A cloud sign-in limited to `main` refuses it. Let the scheduled run start the same workflow on `main` and wait.

### L-113 `DELETE` in Postgres leaves the bytes behind (T-064)
→ They stay in the write-ahead log and the table file until reused. Raw audio must not rely on `DELETE` alone (T-136).

### L-114 `getByText('Payment company')` also matches longer sentences (T-113)
→ It ignores case and matches parts, so the test failed when the page was slow. Use `{ exact: true }`.

### L-115 A new clinic route fails the database tests until its roles are decided (T-129)
→ Add it to the table in `apps/api/src/front-desk.db.test.ts`.

### L-116 "The first patient in a cabin" is somebody else's patient in a clinic with two doctors (T-129)
→ Any default choice of a visit filters by the signed-in doctor. Test with two doctors.

### L-117 One database connection per request: never call file storage inside a `withClinic` transaction (T-134)
→ It waits for itself. Take a turn in one short transaction, write the file, then record the result.

### L-118 Playwright's default headless browser downloads PDFs instead of showing them (T-134)
→ A test that prints one needs `test.use({ channel: 'chromium' })`.

### L-119 `db migrate` and `pnpm test:db` at the same time collide (T-134)
→ Both create the same roles. Run one after the other.

### L-120 An outside company's webhook uses the clinic site's address, not the API's (T-132)
→ The Mumbai API answers only calls that come through our sites.

### L-121 A new control table with a `clinic_id` fails `pnpm test:db` until it is listed (T-126)
→ Add it to `packages/db/test/isolation.db.test.ts`.

### L-122 A public route has no signed-in clinic, so storage in Postgres is empty there (PR 147)
→ Give it one narrow SECURITY DEFINER read for exactly that row. Test it with the app's own storage: a test with injected memory storage hid the fault.

### L-123 A systemd unit with `DynamicUser` and a blocked metadata service hung for 5 minutes at start (2026-12-25)
→ Programs that look up their home run `getent`, and Google's login module waits for the metadata service. Set `Environment=HOME=/nonexistent`.

### L-124 The CDCI medicine list uses American names and ends each line with one more, empty cell (T-057)
→ `packages/safety/src/names.ts` gives one name; never put salts, hydrates or groups in it.

### L-125 A right given `ON DATABASE` is not in a `pg_dump` of that database (T-136, T-139)
→ A migration that gives one needs the same line in `infra/server/restore-db.sh`. `infra/server/test/container_test.py` compares both servers. It does not run in CI: run it once per release and after migrations that touch rights.

### L-126 Inside a SQL function `LIKE x || '%'` can't use an index (T-140)
→ Compare a range with `~>~` and `~<~`.

### L-127 A check that hides its error answers "no" when it could not ask (T-139)
→ Before anything is deleted, only a clear answer from the database counts. `common.sh` stops otherwise.

### L-128 A connected cloudflared holds UDP ports open on every address (2026-12-25)
→ `soma-check` leaves out only those of the tunnel service's own process. A container without a real tunnel does not show this.

### L-129 "Google does not train on it" is not "nobody reads it" (T-095)
→ Flagged prompts can be read by staff and kept for 90 days, unless the customer has a Master Agreement.

### L-130 `INSERT … ON CONFLICT DO UPDATE` also runs BEFORE INSERT triggers (T-095)
→ A trigger that refuses a new row refuses the update of an existing one too. Use a plain UPDATE where the row exists.

### L-131 A new outside script, frame, font or host is refused by the page rules (T-059)
→ Allow it in `apps/<site>/public/_headers`. The dev server does not send that file; `web-protection.spec.ts` does.

### L-132 Tests that call the API like a browser must send the right origin (T-059)
→ The origin of the address they call, or a localhost one with `APP_ENV=test`. A visitor's address is `cf-connecting-ip`, never `x-forwarded-for`.

### L-133 A page that asks who is signed in needs that answer in its browser test (PR 153)
→ Import `test` from `apps/web/e2e/signed-in.ts`; without it the page goes to the sign-in.

### L-134 A mark that protects data must not be one click in the admin (T-077)
→ "Back to test data" was also the lock of the script that deletes everything. The database refuses it now (T-141).

### L-135 `/api/health` stays `ok` when every other call through a site is refused (T-077)
→ It needs no site key. A check must also ask something that does.

### L-136 Reading a guide does not show its gaps, following it does (T-077)
→ Follow it word for word on an empty copy. The missing key in `BACKUPS.md` showed after two minutes.

### L-137 `/health` must stay exactly `{"ok":true}` (T-141)
→ `api-watch.sh`, `api-release.sh` and `start-real-db.sh` compare the whole text, and the watcher restarts the API on anything else. New facts go behind `/health?…`.

### L-138 Container tests use the files in the working folder, and the server's own mark (T-141)
→ Don't merge while `container_test.py` runs. A test that stops Postgres must first move `/etc/soma/holds-real-data` away.

### L-139 Playwright's `page.route` can't answer the `keepalive` request of a closing page (T-142)
→ The request does reach a real server. Note the page's own `fetch` call instead.

### L-140 "Invalid code" for the right code: the account has an authenticator (PR 169)
→ Better Auth answers a right email code with `twoFactorRedirect` and uses the code up. A sign-in page that ignores that answer shows the next try as wrong. Every sign-in page must handle it.

### L-141 Compiled `.js` files beside the `.ts` configs got committed (T-143)
→ A stray `tsc` without `--noEmit` wrote `playwright.config.js` and others, and tools may then read the old copy. Look at `git status` before `git add -A`.

### L-142 Offline recording tests that fail now and then (PR 171)
→ They counted the empty `m-alive-` marker as a recording. Count recordings without it. The app was right.

### L-143 A small sample list hides faults that the real list shows (PR 175)
→ With 94,189 brands there is nearly always some match, so "take the first match" added a different medicine. Test every search with names that are not in the list, and with many near matches. Only a GREEN match may be taken without a choice.

### L-144 A new kind of record must be added to the owner's download (T-145)
→ Add it to `EXPORT_PARTS` in `apps/api/src/clinic-export.ts`. If its table belongs to a dock, its migration also calls `app.let_owner_download('<table>')`. No test catches a forgotten table.

### L-145 An admin page must resolve a provider the way the API does (PR 175)
→ The storage card left out the Postgres store and showed "memory", and Save would have moved new files there.

### L-146 A cloud session can't push a tag (HTTP 403)
→ Merge the release into `main` from the cloud, then push the tag from the Mac: `git fetch origin main && git tag -a vX.Y.Z -m "Release vX.Y.Z" origin/main && git push origin vX.Y.Z`. **Deploy production** needs the tag.

### L-147 A search in `drugs_master` without `app.user_id` finds nothing and gives no error (T-125)
→ Even for a superuser. A script that scores against the list must first look up a medicine that is there, and stop if it is missing.

### L-148 A word that also stands in a medicine's name must not count as a number (PR 179)
→ "sat" as a spelling of seven made "Sat Isabgol" count as a spoken 7, so an invented 7 would pass. Check each new number word against the names in the list.

### L-149 Names of illnesses can't be compared by likeness (PR 185)
→ "hyperthyroidism" passed as another spelling of "hypothyroidism". Compare by sound without the vowels, test each pair of opposites both ways, and leave out what is in doubt.

### L-150 Vertex AI can return PROHIBITED_CONTENT on routine clinical audio when systemInstruction holds the rules (PR 201)
→ Even with `safetySettings: OFF`, Gemini on Vertex returned `promptFeedback.blockReason: PROHIBITED_CONTENT` on a routine diabetes consult (`c045`) while `SCRIBE_SYSTEM_PROMPT` sat in `systemInstruction`. Retrying once with the prompt prepended to the user text part resolves it cleanly.

### L-151 A search by name must be a POST with the text in the body (T-080, T-160)
→ `?q=<name>` in the address ends up in logs and browser history. Copy `POST /api/patients/search`.

### L-152 Free text about a patient in a new column needs three things (T-160)
→ Erasure clears it (`DELETE /api/patients/:id`), the owner's download shows it (L-144), and no audit row or message holds it.

### L-153 A machine with Node 22 can't install since the move to Node 24
→ `pnpm install` stops on `engines`. On a Mac: `nvm install` (reads `.nvmrc`). A cloud session ships Node 22: download `node-v<.nvmrc>-linux-x64.tar.xz` from nodejs.org, check it against the sum in `infra/server/build-api.mjs`, unpack it outside the repo, put its `bin` first on `PATH`, then `corepack enable --install-directory <that bin>`.

### L-154 A QR code must be read back in a test, not only drawn (T-169, T-176)
→ Two home-made encoders passed tests on size and corner squares, and no phone could read them. Use `qrcode-generator`, and decode the result with `jsqr`.

### L-155 Cloudflare Pages joins a header set by two matching `_headers` rules (T-168, T-176)
→ With two content rules the stricter one wins. Remove the first with `! Content-Security-Policy` in the later rule. Check with `wrangler pages dev <dist>` and `curl -I`.

### L-156 A window the app opens keeps the app's content rules (T-169, T-176)
→ An inline `<script>window.print()</script>` in it never runs. Call `popup.print()` from the app. The dev server doesn't send the rules, so it looks fine there.

### L-157 Changing clinic must load the app again (T-167, T-176)
→ Doctor and owner land on the page they were on, so nothing is fetched again. Use `switchClinic` or `startInClinic` in `auth-client.ts`.

### L-158 An animation that ends on `transform` must not keep its last frame (T-177)
→ `fill: both` or `forwards` leaves a transform on the element, and anything `fixed` inside it is then placed against that element. Use `backwards`: the page is already in its final state.

### L-159 A mark that slides between words is measured when it moves, not stored (T-177)
→ Tab labels change width ("3 waiting" to "4 waiting") without the choice changing, so a stored place is stale. `useGlidingMark` reads both words at the change.

### L-160 A call-off that fails must not be followed by the thing it was meant to stop (T-180)
→ The autopay job swallowed a failed cancel and then took the money in the same pass. The decision (`unwanted`) is now kept, and nothing is taken against it. Test such steps with a company that says no.

### L-161 The test site's Worker can't use the Aiven database (T-180)
→ `DATABASE_ERROR` on every call since the sites left the server (25 December). Most likely the certificate: Aiven signs its own, and a Worker accepts only public ones (tried with a self-signed Postgres: `TLS handshake failed: invalid peer certificate`). postgres.js on Node doesn't check it with `sslmode=require`, so migrate and seed still work. Hyperdrive would solve it. Until then use `infra/local/try-soma.sh`.

### L-162 A 5xx reply loses its words (T-180)
→ `Test connection` answered 502, so the person read "Not saved. Try again in a minute." instead of "Razorpay did not accept these keys". What a person can mend is a 4xx.

### L-163 Razorpay's invoice list leaves out registration links (T-180)
→ `GET /invoices?receipt=` answers with an empty list for an autopay approval, although the link is an invoice and `GET /invoices/:id` knows it. Making a second link with the same receipt is a 400. So the clinic approved and Soma never noticed. Look for the order (`GET /orders?receipt=`) and keep the link's id in the order's notes. A new order is only in that list after up to a minute, so "not there" right after making it means nothing. A fake that is written from the docs can't show this: try the real test keys once before a release.

### L-164 Our server can't reach an outside service that has no IPv6 address (T-180)
→ `soma-db` has IPv6 only, Razorpay has IPv4 only, so on the live site every call failed ("Razorpay could not be reached") although all tests, run elsewhere, passed. The calls now go through the clinic site on Cloudflare (`/relay/razorpay/`, `infra/deploy/pages-site.mjs`). Before using a new service, look for an AAAA record. Pass the whole settings object on: the admin routes built their own with one field, and lost the new one (v1.3.3).

### L-165 Autopay database tests fail between 00:00 and 00:30 India time
→ The tests took `today` as the India date but ran the job at minute 7 of the current UTC hour, which was still the day before. The job now runs at a fixed hour of `today`. Build a test's clock from the same day it uses for its data.

### L-166 A database test failed from the first day of January (T-187)
→ `packages/db/test/world.ts` counted visits in `2026-12-01`, while the app counts in the current month, so a clinic had two rows from January. Test data for "this month" comes from the clock (India time), not from a fixed date.

### L-167 A bill on the screen is not a lock (T-188)
→ New clinics opened when their owner agreed, and the bill came on the next page, so nobody had to pay. What must happen before a clinic may work belongs in `app.clinic_is_stopped()` and `app.agreement_state()`, which every route and feature reads, never in the order of the pages.

### L-168 Two database tests failed in a full run and passed alone (T-190)
→ The `front-desk` test asks every route as every role: 16 to 26 seconds by itself, too near the limit of 30 on a busy computer. It now has 120. The `isolation` test on tables without access counted rows that only other test files had left behind, so the order of the files decided. A test adds the rows it needs itself.

### L-169 A rebuilt database function lost a rule that a later migration had added (T-191)
→ `app.google_scribe_missing` was made in control 0031 and made stricter in 0042. Migration 0050 started from the copy in 0031, so a clinic that said no to Google in its agreement would have been let through. The full database tests on GitHub caught it. Before `CREATE OR REPLACE FUNCTION`, search all migrations for the function's name and start from the newest copy.
