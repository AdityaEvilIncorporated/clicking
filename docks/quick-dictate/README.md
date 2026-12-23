# Quick Dictation (`quick-dictate`)

Fallback prescription workflows (T-023) so doctors can always finish a prescription even when `ambient-scribe` is off or its per-clinic gate is closed:

1. **Quick Dictation (`POST /api/d/quick-dictate/encounters/:id/dictate`)**
   - Push-to-talk / tap-to-record short audio clip (≤ 60 s, ≤ 512 KB, Opus WebM/OGG or WAV).
   - Runs `@clinic-os/scribe` `extractEncounter` via `@clinic-os/station/ai` (`createScribeProvider`), `@clinic-os/scribe/db` `createDbDrugMatcher`, and deterministic `@clinic-os/safety` checks.
   - Processes audio bytes strictly in memory, zeroes the buffer in `finally`, stamps `dk_quick_dictate_clips.wiped_at` immediately (≤ 5 min, AGENTS A1.3), and appends a zero-PII `quick_dictate.audio_wiped` row to `audit_logs`.
   - `mergeDictatedDraft()` merges newly dictated rows into the active working draft without wiping manual doctor edits.
   - Consent (T-065): only an owner or doctor may send a clip, and `api/consent.ts` reads the patient's latest `ambient_recording` consent for every clip. A refusal is 403 (`consent_required`, `role_not_allowed`, `encounter_not_found`); the clip is zeroed in memory and never reaches the AI or the database.
2. **Repeat Last Rx (`POST /api/d/quick-dictate/encounters/:id/repeat-last`, `buildRepeatLastDraft`)**
   - Copies medications, diagnosis, advice, and investigations from the patient's latest `approved` prescription in the same clinic into a new working `RxDraft`.
   - Clears `source_quote` to `null` on every copied row and returns `needs_confirm` indexes so the doctor must tap to confirm each copied dose. Never auto-approves.
   - Carries no voice, so it needs no voice consent.

| Path | What |
|---|---|
| `manifest.ts` | Dock manifest (`tier: 'mvp'`, route `/quick-dictate`, slot `consult.dictate`, table `dk_quick_dictate_clips`) |
| `api/` | Hono routes, pure `mergeDictatedDraft`, pure `buildRepeatLastDraft`, SQL & memory repos |
| `ui/` | `QuickDictateButton`, `QuickDictateSlot`, `QuickDictatePage`, `Locked`, `Skeleton` |
| `db/` | `catalog.sql`, `migrations/0001_init.sql` (forced RLS via `app.enable_dock_rls`), `seed.sql` |
| `tests/` | Manifest, API + no-PII + merge + repeat-last unit tests, UI SSR tests, Postgres RLS isolation test |
