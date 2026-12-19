# dock-matrix-test
`pnpm dock:matrix` (also part of `pnpm test`; CI runs it as its own step). Boots the real API
(`createApp`) and web app (`App`, `StationShell`) with the real dock registries for every
combination: all on, all off, each dock alone. For each: every dock's `/api/d/<id>` is 200 when on
and 403 when off, `/api/docks` reports the set, the sidebar lists exactly the enabled docks, enabled
pages render via their lazy loader and disabled ones show their LockedFeatureCard without the loader
being called. A test-only fixture dock keeps the matrix meaningful while the repo has one real dock.
