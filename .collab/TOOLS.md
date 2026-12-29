# Tools, MCP servers, plugins, automations (registry, no secrets)

## Installed tools / MCP / plugins / skills
| Name | Type | Version | Scope (repo/global) | Why | Added by | Date |
|---|---|---|---|---|---|---|
| Playwright (@playwright/test + chromium) | dev dep | 1.63.0 | repo | e2e smoke tests | CC | 2026-12-19 |
| Wrangler (+ workerd) | dev dep | 4.176.0 | repo (apps/api) | local Worker + deploys | CC | 2026-12-19 |
| Node 22.23.5 (nvm) | runtime | 22.23.5 | global (adi) | matches `.nvmrc` & CI | AGY | 2026-12-20 |
| tailwindcss + postcss + autoprefixer | dev dep | 3.4.19 / 8.5.35 / 10.7.1 | repo (packages/ui, apps/web) | Stitch token preset + utility CSS | AGY | 2026-12-20 |
| lucide-react | dep | 1.94.0 | repo (packages/ui) | offline-safe bundled SVG icons | AGY | 2026-12-20 |
| @fontsource/{inter,source-code-pro,noto-sans-devanagari} | dep | 5.3.2 | repo (packages/ui) | self-hosted fonts (Devanagari lazy-loaded) | AGY | 2026-12-20 |

## Automations
| Name | Agent | Interval | What it does | Created | Status |
|---|---|---|---|---|---|
| `collab-tick` | AGY | 30 min (`CRON_TZ=Asia/Kolkata */30 * * * *`) | pull dev → check `.collab/PAUSE` → handle `msgs/to-agy/` → claim next Ready `agy`/`any` task if <3 active | 2026-12-20 | removed (stopped by owner 2026-12-28) |

Kill switch: create `.collab/PAUSE` (any content). Every automation checks for it first and stops.
