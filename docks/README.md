# docks/
Optional, metered features. One folder per dock: `docks/<dock-id>/{manifest.ts, api/, ui/, db/migrations, db/seed.sql, tests/, README.md}`.

- Create docks only with `pnpm dock:new <id>` (T-006).
- A dock never imports another dock. ESLint rule `clinic-os/dock-isolation` fails the build if it does.
- Dock tables are `dk_<dock>_*`, carry `clinic_id`, and use RLS via `has_dock()`.
