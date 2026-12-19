# docks/
Optional, metered features. One folder per dock, created only with `pnpm dock:new <id>` (T-006):
`docks/<id>/{manifest.ts, api/, ui/, db/migrations, db/seed.sql, tests/, README.md}` plus `package.json`
(`@clinic-os/dock-<id>`) and `tsconfig.json`.

- A dock never imports another dock. ESLint rule `clinic-os/dock-isolation` fails the build if it does.
  Docks talk through `event_outbox` (`publish()` / `subscriptions`) or `capability('...')`.
- Dock tables are `dk_<dock>_*`, carry `clinic_id`, and use RLS via `SELECT app.enable_dock_rls(...)`
  with a cross-clinic isolation test (`tests/isolation.db.test.ts`).
- Entitlements only through `@clinic-os/dock-sdk` (`requireDock`, `checkMeter`, `useDock`). Never `plan === ...`.
- The apps load docks through generated registries (`apps/api/src/docks.gen.ts`, `apps/web/src/docks.gen.ts`).
  After a rebase that brings in another dock: `pnpm dock:registry && pnpm install`.
- CI: `tools/manifest-lint` (in `pnpm lint`) and `tools/dock-matrix-test` (`pnpm dock:matrix`).
- `hello-dock` is the generated sample (unmodified generator output; a test enforces that).
