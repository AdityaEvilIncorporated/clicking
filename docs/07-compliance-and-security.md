# 07 — Compliance, Privacy & Security (India)

*Checked: December 19, 2026*

> **Summary:** India's regulatory deadline is real: the **DPDP Rules, 2025** were notified in November 2025, with core compliance obligations (notice, consent, retention, security safeguards, 72-hour breach reporting) taking full effect on **May 13, 2027** ([DPDP Act India](https://dpdpactindia.in/), [MedBrains](https://medbrains.in/)). Design **unbundled bilingual consent**, **short audio retention (auto-delete in 24h–7d)**, **India data residency**, and **NMC/IMC prescription fields** from Day 1. Crucially, position Clinic OS strictly as **clinical documentation software (human-in-the-loop)**—not automated diagnosis or dosing—to stay outside **CDSCO SaMD** medical device licensing under CDSCO's 2026 Medical Device Software guidance ([TraccGlobal](https://traccglobal.com/), [Freyr](https://www.freyrsolutions.com/)). *Not legal advice—verify flagged items with an Indian healthcare privacy lawyer before paid launch.*

---

## 1. Recording Consent Flow (DPDP Act 2023 + Rules 2025)

Under the **Digital Personal Data Protection (DPDP) Act, 2023** and **DPDP Rules, 2025** (notified Nov 2025; Consent Managers live Nov 13, 2026; core enforcement **May 13, 2027**), clinics are **Data Fiduciaries**, Clinic OS is a **Data Processor**, and patients are **Data Principals** ([DPDP Act India](https://dpdpactindia.in/), [DLA Piper](https://www.dlapiperdataprotection.com/)).

**Consent must be free, specific, informed, unconditional, and unambiguous—blanket admission forms are invalid** ([ConsentAccess](https://consentaccess.in/)).

### Practical Clinic Recording Flow (Zero-Friction + Compliant)
1. **Unbundled Itemized Notice (Rule 3):** Separate checkboxes/toggles (never bundled!) in **English + local language (Hindi/regional)** ([Data Protection Act India](https://dataprotectionactindia.com/)):
   - *(a) Ambient audio recording to assist the doctor in drafting your prescription (audio deleted within 72 hours).*
   - *(b) Sending your prescription PDF and reminders via WhatsApp.*
2. **Capture Point:** Reception displays a concise bilingual card / tablet toggle during check-in (or via WhatsApp pre-check-in) and logs `consents` with timestamp, notice version, and staff ID.
3. **In-Cabin Visual Indicator & Easy Opt-Out:** Place a clear physical tent card on the doctor's desk (*"This clinic uses an AI assistant to draft prescriptions. Tell the doctor if you prefer not to be recorded"*), plus a visible pulsing red mic indicator on screen. If the patient declines, the doctor clicks **"Skip Recording"** and uses Quick Dictation *after* the patient leaves or manual templates.
4. **Minors & Emergencies:** The DPDP Act mandates verifiable parental consent for children (<18), though 2025 Rules include targeted carve-outs for clinical/mental healthcare establishments to avoid delaying care ([Data Protection Act India](https://dataprotectionactindia.com/)). Section 7 exempts genuine medical emergencies ([Data Protection Act India](https://dataprotectionactindia.com/)).

---

## 2. NMC Prescription Requirements

- **Regulatory Status:** The *NMC Registered Medical Practitioner (Professional Conduct) Regulations, 2023* were placed **in abeyance** in August 2023; therefore, the **IMC (Professional Conduct, Etiquette and Ethics) Regulations, 2002** (as amended through 2016) remain the governing standard alongside **Drugs Rules, 1945 (Rule 65)** ([Medabha](https://medabha.com/), [PIB](https://www.pib.gov.in/)).
- **Mandatory Fields Clinic OS Must Enforce on Every Printed/PDF Rx:**
  1. Doctor's full name, recognized qualifications, and **State Medical Council / NMC registration number** (IMC Clause 1.4.1; [DrMate](https://drmate.in/)).
  2. Clinic name/address, date, and patient's **name, age, sex** (plus **address** for Schedule H/H1/X under Drugs Rule 65(10), and **weight** for pediatric visits).
  3. **Generic drug names legibly (preferably ALL CAPS)** alongside any brand name (IMC Clause 1.5; [PIB](https://www.pib.gov.in/)).
  4. Exact strength, dose form, frequency, route, and duration.
  5. Doctor's physical or digital signature (plus duplicate print flag for **Schedule X** drugs).
- **Clinic OS Guardrail:** Block "Approve & Sign" until the doctor's profile has a verified registration number and council on file.

---

## 3. ABDM / ABHA Integration Roadmap

Do **not** chase ABDM certification in your 10-week MVP; build ABDM-ready fields (`abha_number`, `abha_address`, NRCeS CDCI drug codes, FHIR-mappable JSON) now and certify in V1/V2 via the [ABDM Sandbox](https://abdm.gov.in/):
1. **Milestone 1 (M1 — V1):** ABHA creation/verification (Aadhaar/mobile OTP) + Scan & Share QR check-in ([ABDM](https://abdm.gov.in/)).
2. **Milestone 2 (M2 — V2):** Health Information Provider (HIP) — link signed prescriptions (FHIR R4 `PrescriptionRecord`) to patient ABHA with consent.
3. **Milestone 3 (M3 — V2/V3):** Health Information User (HIU) — pull patient's prior records from other hospitals/labs.
4. **Sandbox Exit:** Requires functional testing, a **WASA / Safe-to-Host security audit by a CERT-In / STQC empaneled auditor**, and NHA committee demo ([ABDM](https://abdm.gov.in/), [DigiEn](https://digien.in/)). Budget ~₹1.5L–₹3L and 8–12 weeks (`UNVERIFIED` exact 2026 auditor quotes).

---

## 4. Data Residency, Retention, Encryption & Breach Handling

- **Data Residency:** While **DPDP Act Section 16** permits cross-border transfers except to government-blacklisted countries, **Section 16(2)** preserves stricter sectoral rules—and ABDM/NHA Health Data Management guidelines strongly expect India residency for national health stack participants ([DPDP Act India](https://dpdpactindia.in/), [ABDM](https://abdm.gov.in/)). **Decision:** Keep **100% of data in India** (AWS Mumbai `ap-south-1`, GCP Mumbai `asia-south1`, Sarvam India servers) and require **Zero Data Retention (ZDR) / no-training** API contracts with all AI vendors.
- **Retention — Audio vs. Transcript vs. Prescription:**
  - **Raw Audio:** Highest privacy liability and storage cost. **Auto-delete within 72 hours** (or 24 hours post-approval via S3 lifecycle rule; allow a 7-day opt-in only during pilot QA with explicit consent).
  - **Raw Transcript:** Auto-delete after **30–90 days** once the signed prescription is finalized (verify exact litigation-defense trade-off with lawyer).
  - **Signed Prescription & Clinical Record:** Retain per NMC/IMC medical record retention norms (minimum **3 years** for indoor/clinical records; longer for medico-legal/pediatric cases — verify outpatient statutory duration with lawyer) and then erase per DPDP storage limitation ([DPDP Act India](https://dpdpactindia.in/)).
- **Security Controls:** TLS 1.3 in transit; AES-256 encryption at rest (AWS KMS); Postgres RLS tenant isolation; RBAC with least privilege; immutable append-only `audit_logs` (who viewed/edited/approved/printed what); signed time-limited URLs (15 min) for PDFs and audio; automated daily encrypted backups.
- **Breach Handling (Rule 7, DPDP Rules 2025):** Upon discovery of a personal data breach, notify the **Data Protection Board of India (DPBI)** and affected patients within **72 hours** ([CloudArmor](https://cloudarmor.in/), [DPDP Act India](https://dpdpactindia.in/)). Penalties reach up to **₹250 crore** for missing reasonable security safeguards and **₹200 crore** for failing to notify ([PIB](https://www.pib.gov.in/)). Maintain a written Incident Response Playbook and CloudTrail/audit alerting from Day 1.

---

## 5. Does Clinic OS Count as a Medical Device (SaMD) in India?

Under **Medical Devices Rules, 2017** and CDSCO's **Guidance Document on Medical Device Software (`CDSCO/MD/GD/MDSW/01/2026`)** ([EvySaif](https://evysaif.com/), [TraccGlobal](https://traccglobal.com/)):
- **Pure EHR, administrative workflows, and clinical transcription/documentation** fall **outside** SaMD regulation ([TraccGlobal](https://traccglobal.com/)).
- Software that **informs, drives, or automates clinical diagnosis/treatment** (e.g., AI suggesting diagnoses not spoken by the doctor, automated risk scoring, or algorithmic dose calculation) risks classification as **Class A/B/C SaMD**, triggering State/Central Licensing Authority approval, ISO 13485 QMS, and clinical validation ([Qualysec](https://qualysec.com/)).

**Strategic Boundary (Non-Negotiable):**
- Frame Clinic OS strictly as an **Administrative & Clinical Documentation Assistant**.
- **Never** let the AI suggest a diagnosis, recommend a drug the doctor didn't mention, or compute pediatric doses automatically in MVP/V1. Deterministic allergy/duplicate-salt flags must be presented as neutral reference alerts with mandatory doctor judgment.

---

## 6. Legal Uncertainty Flags — Verify With an Indian Healthcare Lawyer

Before onboarding your first paying clinic, spend ₹25k–₹50k on a 2-hour review with an Indian health-tech/privacy counsel to confirm:
1. **Exact Data Fiduciary vs. Processor DPA:** Draft a standard B2B Data Processing Agreement (DPA) placing Data Fiduciary consent duties on the clinic while indemnifying Clinic OS appropriately.
2. **Voice Recording Legality in Clinical Settings:** Confirm whether bilingual reception notice + cabin signage + verbal opt-out satisfies DPDP Rule 3 for ambient audio, including when **accompanying family members** speak in the room (`UNVERIFIED` judicial precedent under DPDP Rules 2025).
3. **Outpatient Record Retention Period:** Confirm statutory OPD record retention (IMC Clause 1.3.1 specifies 3 years for indoor patients; confirm state-level Clinical Establishments Act rules for OPD clinics in your launch state).
4. **SaMD Boundary for Allergy/DDI Alerts:** Confirm that deterministic allergy and duplicate-salt warnings in your UI remain outside CDSCO Class B SaMD under `CDSCO/MD/GD/MDSW/01/2026`.
5. **WhatsApp Prescription Privacy:** Confirm whether sending a password-protected/OTP-gated PDF link over WhatsApp is legally safer than sending a direct PDF attachment (since family members share phones in India!).
6. **Digital Signature Validity:** Confirm whether an uploaded doctor signature image + audit timestamp + doctor OTP login suffices for routine OPD e-Rx, vs. when Aadhaar eSign / DSC is required (e.g., Telemedicine / Schedule X).

---

## 7. Opinionated Recommendation

- **Recommended Compliance Posture:** Implement **unbundled bilingual consent + 72-hour audio auto-delete + 100% Mumbai hosting + ZDR AI APIs + strict "extractive documentation only" framing** in MVP. Send prescriptions via a **WhatsApp link gated by patient birth-year / last-4-digits-of-phone** (or direct PDF only when patient opts in).
- **Fallback:** If a pilot clinic refuses any cloud audio storage due to privacy anxiety, run **in-memory streaming/buffer processing** where audio chunks are transcribed in RAM and discarded immediately after the draft JSON is returned (zero audio written to S3).
