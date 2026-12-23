# How Soma fits together

This page describes the code as it is. `docs/06-architecture.md` is early research and is out of date.

## The parts

```mermaid
flowchart LR
  web[apps/web<br/>clinic app] --> api[apps/api<br/>Hono on Cloudflare Workers]
  admin[apps/admin<br/>company admin] --> api
  public[apps/public<br/>public pages] --> api
  api --> station[packages/station<br/>sign-in, storage, realtime, AI]
  api --> docks[docks/*<br/>optional features]
  api --> control[(Control database<br/>no patient data)]
  api --> patient[(Patient database<br/>row security per clinic)]
  station --> ai[AI provider]
```

- **Station** is the shared core. **Docks** are optional features that a clinic can have on or off. A dock never imports another dock: they share data through events (`event_outbox`) and declared capabilities. `docks/README.md` has the rules.
- **Two databases.** The control database holds clinics, users, plans and settings, and never patient data. The patient database holds patients, visits and prescriptions. Code reaches it only through `getClinicDb` / `withClinic`. Details: `packages/db/README.md`.

## How one clinic is kept apart from another

1. The API checks the signed-in user's membership of the clinic.
2. `withClinic` opens a transaction that carries the user and clinic.
3. Postgres row security refuses rows from any other clinic, and refuses a dock's tables when that dock is off.

Every clinic table has an isolation test (`pnpm test:db`).

## From voice to prescription

1. The browser records, removes silence, encrypts each chunk and uploads it (`docks/ambient-scribe`).
2. `packages/scribe` turns it into a draft. Values the doctor did not say stay empty, and each medicine must match the doctor's words.
3. `packages/safety` checks allergies, duplicate salts, schedules and maximum doses. This is plain tested code, never AI.
4. The doctor fills any empty value and approves. An approved prescription cannot be edited.
5. The audio is deleted within five minutes of finishing. A job in `apps/api/src/cron.ts` removes anything left behind.

`AI_MODE` decides which AI may be used: `mock` in tests, `dev_synthetic` for made-up recordings, `vertex_mumbai` for real ones. An address allowlist enforces it (`packages/station/src/ai`, `packages/station/src/egress`).

## Where to look when something breaks

| Problem | Start here |
|---|---|
| Known problem or past fix | `.collab/STATUS.md`, `.collab/LESSONS.md` |
| Sign-in | `packages/station/src/auth`, `apps/api/src/auth-config.ts` |
| A screen in one feature | `docks/<feature>/README.md` |
| Consultation or approval | `apps/api/src/consult-routes.ts`, `apps/web/src/consult` |
| Wrong or missing medicine | `packages/scribe`, `packages/db/src` (matcher), `evals/` |
| Feature on or off for a clinic | `packages/db/README.md` (mirrors), `packages/dock-sdk` |
| Deploy or backup | `docs/DEPLOY.md`, `docs/BACKUPS.md` |

Never copy patient details, tokens or recordings into an issue, log, test or chat.
