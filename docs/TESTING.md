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
pnpm lint        # eslint . (incl. clinic-os/dock-isolation) + the rule's fixture test
pnpm test        # vitest run: all *.test.ts(x) under apps/ packages/ docks/ tools/ evals/
pnpm e2e         # playwright: one smoke test per app (web 5173, admin 5174, public 5175, api 8787)
```
One line: `pnpm typecheck && pnpm lint && pnpm test && pnpm e2e`

## Other commands
- `pnpm evals`: scribe eval gate (stub until T-007). Required for scribe changes: 0% hallucinated doses, ≥ 92% drug F1.
- `pnpm dock:new <id>`: dock generator (stub until T-006, exits 1).
- `pnpm format` / `pnpm format:check`: Prettier (not a CI gate yet).
- Run one app: `pnpm --filter @clinic-os/app-web dev` (or `app-admin`, `app-public`, `app-api`).
- Build a Pages app: `pnpm --filter @clinic-os/app-web build` → `apps/web/dist/`.

## Notes
- E2E starts the dev servers itself. Locally it reuses a server already on the port (L-013); in CI it always starts fresh.
- The API smoke test runs the real Worker locally with `wrangler dev` (workerd).
- Synthetic data only in tests and fixtures. No PII in test names.
