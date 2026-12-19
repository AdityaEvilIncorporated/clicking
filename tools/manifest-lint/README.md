# manifest-lint
`pnpm lint:manifests` (runs inside `pnpm lint`, so CI fails on it). For every `docks/<id>/`:
manifest passes `DockManifestSchema` and matches its folder and package name; routes live under
`/<id>`; `settings` is a Zod object with defaults; subscriptions match `events.consumes`; every
declared table is created by the dock's migrations as `dk_<id>_*` with `app.enable_dock_rls` and
covered by `tests/isolation.db.test.ts`; migrations don't touch core tables (except the dock's own
`docks` catalogue row). Across docks: unique routes and capability providers (unprovided
`requires` is a warning). Also fails when the generated registries are stale, and when app code
branches on a plan name (`plan === '...'`, AGENTS A1.2). Pure checks are in `checks.ts` (unit-tested).
