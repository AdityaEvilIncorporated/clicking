# infra/oracle-docker

Placeholder (T-001b). T-013 builds the production stack here for one Oracle Cloud A1 VM in India (`ap-mumbai-1` / `ap-hyderabad-1`):

- Postgres 16 + PgBouncer + Redis, bound to the internal Docker network only. Ports 5432/6379 are never public (AGENTS.md A1).
- WAL-G continuous encrypted backups to Cloudflare R2.
- The API image from `apps/api/Dockerfile` (multi-arch, runs on linux/arm64).
- Public traffic only through Cloudflare Tunnel / Caddy on 443.

Secrets go into the VM's `.env` or cloud secrets, entered by the owner. Nothing secret is committed here.

For local development use `docker-compose.dev.yml` at the repo root instead.
