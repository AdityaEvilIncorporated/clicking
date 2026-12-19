# infra/oracle-docker

Production stack for one Oracle Cloud A1 VM in India (`ap-mumbai-1` / `ap-hyderabad-1`), T-013.
**Start with [RUNBOOK.md](RUNBOOK.md)**: owner steps from SSH key to deploy, updates, backups, the monthly restore drill and disaster recovery.

- Postgres 16.16 (+ WAL-G 3.0.11), PgBouncer 1.26.2 (transaction mode), Redis 7.4.12, the API image from `apps/api/Dockerfile`, and cloudflared 2026.12.2. All images exact versions, arm64 + amd64.
- No published ports. Postgres, PgBouncer and Redis sit on an internal network; only cloudflared connects out (to Cloudflare), and it can reach only the API (AGENTS.md A1).
- WAL-G: continuous encrypted WAL (≤60 s) + daily base backup to Cloudflare R2, 7 full backups kept.
- The API connects as `clinic_app`, Better Auth as `clinic_auth` (roles from `packages/db`, no superuser, no BYPASSRLS) through PgBouncer; migrations run as `postgres` directly (`scripts/migrate.sh`).
- Secrets only in the server's `.env` / `api.env` (git-ignored). `.env.example` lists the names.

Check it anywhere with Docker (what CI runs, no cloud needed):

```bash
infra/oracle-docker/scripts/ci-check.sh
```

For local development use `docker-compose.dev.yml` at the repo root instead.
