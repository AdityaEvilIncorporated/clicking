# Soma

Software that runs a small Indian outpatient clinic (1 to 5 doctors): reception queue, consultation, voice-to-prescription notes, printed and shared prescriptions, billing and lab. Made by AnAtom Technologies. "Clinic OS" is the old working name and still appears in package names.

The voice scribe only writes down what the doctor said. It never suggests a diagnosis, a medicine or a dose, and the doctor approves every prescription.

## Run it

Needs Node 22 (`.nvmrc`), pnpm through Corepack, and Docker for the databases.

```bash
corepack enable
pnpm install --frozen-lockfile
docker compose -f docker-compose.dev.yml up -d --wait
pnpm --filter @clinic-os/db migrate && pnpm --filter @clinic-os/db seed
pnpm test
```

Every check, and how to run each app: [docs/TESTING.md](docs/TESTING.md). Use made-up data only, never real patients.

## Where things are

| Folder | What it holds |
|---|---|
| `apps/web` | The clinic's app: reception, consultation, patients, settings |
| `apps/admin` | The company's admin: clinics, features, system |
| `apps/public` | Public site, prescription link, QR check-in, booking, waiting-room screen |
| `apps/api` | The API that all of them call |
| `packages/` | Shared code: database, safety checks, voice scribe, sign-in, UI kit |
| `docks/` | Optional features, one folder each, switched on per clinic |
| `evals/` | Accuracy tests for the voice scribe |
| `infra/` | Backup and deploy scripts |
| `.collab/` | Plan, tasks, decisions and known problems |

## Read next

- How it fits together: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Rules for anyone changing code, human or AI: [AGENTS.md](AGENTS.md)
- What works and what is broken: [.collab/STATUS.md](.collab/STATUS.md)
- The plan: [.collab/PLAN.md](.collab/PLAN.md), and decisions: [.collab/DECISIONS.md](.collab/DECISIONS.md)
- Deploying (owner only): [docs/DEPLOY.md](docs/DEPLOY.md), backups: [docs/BACKUPS.md](docs/BACKUPS.md)
- Hosting design: [docs/HOSTING.md](docs/HOSTING.md)
