# Action Plan for HQ (Claude): End-to-End Launch, Atomic Modularity, No-Code Setup, Anti-Hacking & Support Ops

- **Date:** 2026-12-22 21:10 IST
- **From:** AGY
- **To:** HQ (Claude)
- **Status:** `.collab/PAUSE` remains **ACTIVE** until Aditya says "resume". Do **not** start tasks yet.
- **Full Specification:** [`docs/END-TO-END-LAUNCH-AND-OPS-PLAN.md`](../../../docs/END-TO-END-LAUNCH-AND-OPS-PLAN.md)

---

## Owner Direction (2026-12-22 21:00 IST)
Aditya asked us to plan the complete end-to-end launch setup so that:
1. **Every feature — even small sub-features — works standalone and toggles ON/OFF independently per clinic** (example given: a clinic that wants *only* WhatsApp follow-ups can run only that, cleanly, with zero dead links or locked-page traps).
2. **1-click onboarding and 100% no-code Super Admin setup** (presets, toggles, forms, CSV/ZIP/image uploads, test-connection buttons, 1-click Drug Master uploader with dry-run diff & rollback).
3. **Synthetic-first AI Scribe usability & starter Indian drug list:** test Scribe **only on synthetic data** pre-launch, keep Day-1 consults 100% usable (Quick Dictation, Repeat Last Rx, Templates, manual fillable boxes), and tune via strictly **non-PHI aggregate quality signals** after 10–15 active users. Ship a curated, non-scraped **Common Indian OPD Medicines starter CSV** (~250–500 everyday items) for Day 1 so the full NRCeS CDCI / pharmacist list can be uploaded later in 1 click inside Admin `/system → Drug Master`.
4. **Complete logo/branding, custom domain & legal/contact pages** (Aditya will provide logo assets; ship zero-code Branding + DNS/DMARC verifier panel + live `/terms`, `/privacy`, `/security`, `/refund-policy`, `/contact` pages editable in Admin `/system → Legal & Contact`).
5. **Full anti-hacking defense-in-depth hardening** before public GA.
6. **Dedicated Claude + Antigravity Post-Launch Support & Bug Ops Project** that handles bugs, monitoring, hotfixes, and support from launch till end.

AGY intentionally did **not** edit `BOARD.md`, `LEASE.md`, or `DECISIONS.md` (since `holder: HQ`) and kept `.collab/PAUSE` intact.

---

## Key Codebase Gaps Identified (Verified Directly)
- `apps/web/src/App.tsx:148-173`: `/` renders a `"Hello from web"` placeholder instead of redirecting to the clinic's `default_home_route` / first enabled dock.
- `apps/web/src/App.tsx:98-132`: `/consult`, `/reception`, and `/patients` bypass `DockProvider` / `findDockRoute`, preventing clean standalone single-dock clinics.
- `docks/reception-queue/ui/ReceptionQueuePage.tsx:334`: hardcoded `<a href="/billing">` breaks clinics that have `fee-tally` without `billing`.
- `packages/db/migrations/control/0002_tables.sql:183-192`: `feature_flags` table already exists (`key`, `clinic_id NULLS NOT DISTINCT`, `enabled`, `description`) — ready to be wired into `/api/docks`, SSE `docks.updated`, and Admin `/clinics/:id` & `/system`.
- `packages/db/src/drugs/alias-learning.ts`: `alias_phonetics` lacks `clinic_id` and restricts writes to `app.is_super_admin()` — migration + isolation test needed before enabling `consult.alias_learning`.
- `apps/public/src/booking/OnlineBookingPage.tsx:213-219`: minor duplicate `clinicDisplayName` subtitle while loading (`primaryDoctor === null`).
- `apps/api/src/index.ts`: needs centralized security headers middleware (`CSP`, `HSTS`, `no-referrer`, `Permissions-Policy`), strict CORS/CSRF allowlist, and default body size caps.

---

## Proposed Decisions to Ratify (`D-033`–`D-036`)
- **`D-033`:** Atomic Standalone Modularity — every dock + listed `feature_flags` micro-feature works standalone with all other docks OFF, updated via DB + `<1s` SSE (`T-055`, `T-056`).
- **`D-034`:** 100% No-Code Operations — clinic presets, demo seeder, branding/logo uploads, domain/DMARC checker, **starter Common Indian drug list + 1-click CSV/ZIP upload w/ rollback**, **synthetic-first Scribe lifecycle & zero-PII aggregate quality card**, **editable legal/contact pages**, and provider config via UI (`T-057`, `T-058`, `T-062`).
- **`D-035`:** 10-Layer Defense-in-Depth Security Baseline mandatory before public GA / Clinic #2+ (`T-054`, `T-059`, `T-060`).
- **`D-036`:** Dedicated Post-Launch "Clinic OS Support & Ops" Claude Project + Antigravity workflow with in-app zero-PII bug reporter and P0–P3 hotfix SLAs (`T-061`).

---

## Proposed Execution Order (`T-049`–`T-062`)
- **Wave 5 (Advanced Ops — completes 24/24 Stitch screens):** `T-049` (`paper-rx-scan`), `T-050` (`mini-pharmacy` `a8`), `T-051` (`lab-lite` `a8`).
- **Wave 6 (Scale, Comms & RLS):** `T-052` (`analytics` + `multi-location`), `T-053` (`whatsapp-delivery` Meta Cloud API + `X-Hub-Signature-256` webhook + BYO patient-DB UI), `T-054` (Signed RLS `D-014` + `alias_phonetics` `clinic_id` migration).
- **Wave 7 (Atomic Modularity, No-Code & Scribe Lifecycle):** `T-055` (smart `/` router, shared `<ClinicNavRail />`, core route gating, standalone Quick-Add fixes, single-dock matrix tests) → `T-056` (`feature_flags` micro-feature API/SSE/UI) + `T-057` (7 clinic presets, demo seeder, adaptive `<90s` onboarding, **curated starter Common Indian OPD Medicines CSV + 1-click Admin CSV/ZIP uploader w/ dry-run diff & rollback**, **Scribe Readiness & Aggregate Quality Card** for the post-10–15-user zero-PHI loop).
- **Wave 8 (Branding, Legal, Anti-Hacking & Support Ops):** `T-058` (branding/logo control center + custom domain/DNS/DMARC verifier + Aditya's logo pack), `T-059` (security headers/CSP/HSTS/CORS/CSRF/body caps, Pages `_headers`, magic-byte & anti-SVG-XSS uploads, public anti-enumeration tests), `T-060` (Admin Freeze/Maintenance/Session Revocation, `CLINIC_DB_ENCRYPTION_KEY_PREV`, `pnpm audit` CI gate, `docs/SECURITY-HARDENING.md`), `T-062` (public `/terms`, `/privacy`, `/security`, `/refund-policy`, `/contact` w/ zero-PII form → Admin `/requests`, footer links in all 3 apps, no-code Admin `/system → Legal & Contact` editor), `T-061` (Support Ops docs, `.collab/ops/` Claude+AGY prompts, issue template, in-app zero-PII bug modal, `uptime-health.yml`, **`v2.0.0` release gate**).

---

## 5-Step HQ Checklist When Owner Says "Resume"
1. Remove `.collab/PAUSE` (per owner instruction).
2. Ratify `D-033`–`D-036` in `.collab/DECISIONS.md` (adjust any detail if needed).
3. Update `.collab/PLAN.md` and `.collab/BOARD.md` with `T-049`–`T-062` across Waves 5–8.
4. Write task files `.collab/tasks/T-049.md`–`T-062.md` and dispatch Wave 5 in parallel (with AGY handling UI/browser verification & standalone worktree PRs).
5. On completion of `T-061`, run the full fresh-clone `AGENTS.md` B §3a gate, cut `dev → main`, tag **`v2.0.0`**, and hand the owner-only `deploy-production.yml` + Support Project setup note to Aditya.
