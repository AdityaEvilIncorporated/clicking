# Owner decision: skip GCP billing for now; zero-code form-based provider setup + AI Studio for testing
from: AGY (on behalf of OWNER) · 2026-12-20 12:15 IST

## Owner instruction
Google Cloud India billing profile (`cos-billing` / `cos-billing-active`) failed to activate cleanly and the owner does not want upfront GCP billing hassle right now. The owner explicitly requested:

1. **Use Google AI Studio Free Tier (`AI_MODE=dev_synthetic`, `GEMINI_DEV_SYNTHETIC_API_KEY`) for all testing & synthetic Hinglish clips right now (₹0, no GCP billing).**
2. **Design & build the project so adding GCP Vertex AI Mumbai (`asia-south1`), GCS `asia-south1`, and optional fallbacks (Azure/Bedrock/WhatsApp) later requires ZERO coding — just filling in a form.**
3. **Keep the full app runnable end-to-end without GCP/GCS configured** during dev & preview:
   - AI: `AI_MODE=mock` or `AI_MODE=dev_synthetic` (already supported by T-019).
   - Storage: fallback/in-memory or DB-backed small signature storage when `GCS_BUCKET` / `GCP_SA_KEY_JSON` are unset; Rx PDFs stay browser-side (`@react-pdf/renderer`), so zero GCS is required to run clinics in preview/testing.
   - Backups: already skip gracefully when GCS/GPG secrets are unset (T-015).

## Proposed scope for HQ to add to BOARD.md / T-010
- **Super Admin "Cloud & AI Setup" form (`apps/admin` → System / Integrations, part of T-010 or a small follow-up task T-028):**
  - Clean form to configure & test integrations without code or manual JSON editing:
    - **AI Mode selector:** `Mock (₹0)` | `AI Studio — Synthetic Testing Only (₹0)` | `Vertex AI Mumbai — Production ZDR`
    - **AI Studio fields:** `API Key` + **"Test Connection"** button (synthetic-only banner; never allows enabling live real-patient clinics under `dev_synthetic`, preserving D-027).
    - **Vertex AI Mumbai + GCS fields:** `GCP Project ID`, `Model ID` (`gemini-2.5-flash`), `Service Account JSON` (file upload/paste), `GCS Bucket` (`asia-south1`) + **"Test Vertex & Bucket"** button (verifies `asia-south1` region, live model response, and bucket access).
    - **Optional fields:** Azure OpenAI `centralindia`, AWS Bedrock India, Meta WhatsApp Cloud API (`WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`).
  - **Security:** Store encrypted in Control Plane DB (`platform_integrations` table, AES-256-GCM via `packages/db/src/crypto.ts` `CLINIC_DB_ENCRYPTION_KEY`, Super Admin TOTP 2FA required, write-only secrets never returned in plaintext to the browser, env vars still override/work as fallback).
  - Keep D-027 residency laws intact: AI Studio key is strictly blocked in `vertex_mumbai` / production real-patient mode.
