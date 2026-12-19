# create-dock
`pnpm dock:new <id> [--name "Display name"] [--tier mvp|v1|v2|shell] [--description "..."]`

Generates `docks/<id>/` with `manifest.ts` (+ settings), `api/`, `ui/` (lazy page, `Locked` using
LockedFeatureCard, `Skeleton`), `db/migrations/0001_init.sql` (a `dk_<id>_items` table with
`app.enable_dock_rls`), `db/seed.sql`, `tests/` (manifest, API gate, UI lock/lazy, cross-clinic
isolation) and a README. It then refreshes the registries the apps load:
`apps/api/src/docks.gen.ts`, `apps/web/src/docks.gen.ts`, and the apps' `@clinic-os/dock-<id>`
workspace dependencies. Run `pnpm install` afterwards.

`pnpm dock:registry` rewrites the registries alone (after a rebase brings in another dock).
`tools/manifest-lint` fails CI when they are stale.
