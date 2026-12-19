# Tools, MCP servers, plugins, automations (registry, no secrets)

## Installed tools / MCP / plugins / skills
| Name | Type | Version | Scope (repo/global) | Why | Added by | Date |
|---|---|---|---|---|---|---|
| Playwright (@playwright/test + chromium) | dev dep | 1.63.0 | repo | e2e smoke tests | CC | 2026-12-19 |
| Wrangler (+ workerd) | dev dep | 4.176.0 | repo (apps/api) | local Worker + deploys | CC | 2026-12-19 |

## Automations
| Name | Agent | Interval | What it does | Created | Status |
|---|---|---|---|---|---|

Kill switch: create `.collab/PAUSE` (any content). Every automation checks for it first and stops.
