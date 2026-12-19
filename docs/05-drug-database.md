# 05 — Indian Drug Master Database & Safety Checks

*Checked: December 19, 2026*

> **Summary:** Do **not** build a drug database from scratch or scrape consumer pharmacy sites (copyright and clinical liability risk). For MVP/V1, use a **two-layer hybrid**: seed your canonical generics, strengths, and dose forms from India's free **NRCeS Common Drug Codes for India (CDCI / SNOMED CT India Drug Extension)** paired with a **licensed commercial Indian brand feed** (or a clean, curated top-5,000 OPD brand master for the pilot), then layer **deterministic allergy, duplicate-salt, and schedule H/H1/X checks** in code. Defer full commercial DDI (DrugBank / CIMS API) until V1 revenue justifies the annual license.

---

## 1. Where to Source an Indian Drug Master Database

India has ~250,000+ branded generic SKUs (mostly local combinations and regional brands) and no single free, complete, commercially clean master table. Here are your real options:

| Source | Coverage | Licensing & Legal Status | Pros / Cons |
| :--- | :--- | :--- | :--- |
| **[NRCeS SNOMED CT India Drug Extension / CDCI](https://www.nrces.in/)** | Standardized Indian generic substances, strengths, dose forms, and expanding national clinical drug codes maintained by C-DAC/MoHFW ([NRCeS](https://www.nrces.in/)). | India is a SNOMED International member country ([SNOMED](https://www.snomed.org/)). Domestic use in India requires free/streamlined affiliate registration with NRCeS/SNOMED International ([NRCeS licensing](https://www.nrces.in/)). | **Best canonical backbone** for ABDM/FHIR interoperability and generic-salt normalization. **Gap:** Does not cover every regional Indian brand SKU or live MRP/discontinued status. |
| **[CIMS India](https://www.mims.com/india) / MIMS** | Gold-standard Indian branded drugs, salt compositions, monographs, dosages, contraindications, and DDI data ([MIMS](https://www.mims.com/)). | Proprietary commercial enterprise license (custom annual quotes; exact INR pricing `UNVERIFIED`—typically ₹5L–₹25L+/year for commercial EHR embedding `UNVERIFIED`). | Highest clinical credibility and brand freshness in India. **Con:** Too expensive for a solo pre-revenue MVP. |
| **[DrugBank Clinical API](https://www.drugbank.com/)** | Global molecule/salt reference, gold-standard DDI engine, allergy class hierarchies, and dosage references ([DrugBank](https://www.drugbank.com/)). | Commercial tiered license (not open-source for commercial apps; [DrugBank](https://www.drugbank.com/), exact API pricing `UNVERIFIED`). | Best-in-class salt-level DDI & allergy classes. **Con:** Weak coverage of Indian domestic brand names and fixed-dose combinations (FDCs). |
| **Indian Drug API Vendors** (e.g., [DrugSetu](https://www.drugsetu.com/), HealthOS/MedWiki-style aggregators) | 150k–250k+ Indian brands, salts, pack sizes, schedules, MRP ([DrugSetu](https://www.drugsetu.com/)). | Commercial startup-friendly API/data licenses (pricing `UNVERIFIED`; verify data provenance before signing). | Faster and cheaper than CIMS for Indian brands. **Risk:** Verify in contract that their data isn't scraped illegally from 1mg/PharmEasy. |
| **Public / Scraped Datasets** (e.g., [Kaggle 250k Indian Medicine datasets](https://www.kaggle.com/), scraping 1mg/PharmEasy) | Large brand coverage scraped from e-pharmacies. | **High legal risk:** Scraping 1mg/Tata/PharmEasy violates Terms of Service and Indian Copyright Act database rights. Stale data (banned FDCs remain listed). | **Do NOT ship in production.** Acceptable *only* for offline internal ASR fuzzy-match testing if license permits—never as a clinical source of truth. |
| **[RxNorm (US NLM)](https://www.nlm.nih.gov/research/umls/rxnorm/)** | Global standardized generic molecule IDs (RXCUIs) ([NIH/NLM](https://www.nlm.nih.gov/research/umls/rxnorm/)). | Free / open public domain (US government). | Useful secondary salt mapping ID, zero Indian brands. |

### Statutory Drug Schedules (Mandatory Metadata)
Every drug record must store its legal schedule under the **Drugs and Cosmetics Act, 1940** and **Drugs Rules, 1945** ([Ratifye/CDSCO summary](https://cdsco.gov.in/), [NTEP](https://ntep.in/)):
- **OTC / Non-scheduled**
- **Schedule H:** Standard Rx-only drugs (antibiotics, antihypertensives, antidiabetics).
- **Schedule H1:** Critical antibiotics (3rd/4th-gen cephalosporins, carbapenems), anti-TB drugs, and certain habit-forming drugs; pharmacies must keep an H1 register for **3 years** ([NTEP](https://ntep.in/)).
- **Schedule X:** High-abuse psychotropics/narcotics; requires duplicate prescription (pharmacist retains copy for **2 years**).

**Critical NMC Rule:** Always store `brand_name` **linked to** `generic_salts[]`. Under active **IMC Regulations 2002 (Clause 1.5, 2016 amendment)**, prescriptions should include generic names legibly (preferably capitals) ([PIB](https://www.pib.gov.in/)). Clinic OS should automatically print `Brand Name (GENERIC SALT + STRENGTH)` so doctors prescribe naturally while staying compliant.

---

## 2. Database Schema & Fuzzy Matching of Misheard Drug Names

Hinglish ASR frequently mangles drug brands phonetically:
- *"Augmentin 625"* → `"Og men tin 625"` / `"Argument in 625"`
- *"Pan-D"* → `"Pandi"` / `"Pan Dee"` / `"Pandey"`
- *"Azithral 500"* → `"Ajit ral 500"` / `"Azitrol"`
- *"Telma H"* → `"Tel ma H"` / `"Thelma H"`
- *"Glycomet GP2"* → `"Glyco met GP 2"`

### 4-Stage Matching Pipeline (Runs in < 15ms in Postgres)
1. **Normalize & Strip Noise:** Lowercase, remove dosage words (`tab`, `tablet`, `cap`, `syrup`, `mg`, `ml`, `drops`), collapse spaces/hyphens (`"pan - d"` → `"pand"`). Extract numeric strength separately (`625`, `500`, `40`).
2. **Doctor's Personal Formulary Boost (Highest Signal):** First search the doctor's own `doctor_formulary` (their top ~100 frequently prescribed brands) + specialty top-500 list. A doctor who prescribed *Pan-D* 40 times this month almost certainly didn't mean *Pandey*!
3. **Hybrid Trigram + Phonetic Retrieval (PostgreSQL):**
   - Enable `pg_trgm` (trigram similarity) and `fuzzystrmatch` (`dmetaphone` / Double Metaphone) in Postgres.
   - Maintain an `alias_phonetics` table of known Indian ASR mishearings (`"pandi" -> "Pan-D"`, `"dholo" -> "Dolo"`, `"ajitral" -> "Azithral"`, `"crosin" -> "Crocin"`), auto-enriched whenever doctors correct a draft in production!
4. **Composite Re-Ranking Score:**
   $$\text{Score} = 0.45 \cdot \text{trgm\_sim} + 0.25 \cdot \text{phonetic\_match} + 0.15 \cdot \text{strength\_match} + 0.15 \cdot \text{doctor\_freq\_prior}$$
   - `Score ≥ 0.88` + exact strength match → **GREEN** (auto-selected).
   - `0.72 ≤ Score < 0.88` → **AMBER** (auto-populated with yellow underline + top-3 dropdown).
   - `< 0.72` → **RED** (kept as raw text; forces doctor to pick from autocomplete or confirm free-text).

---

## 3. Clinical Safety Checks: Allergies, Interactions & Dose Sanity

**Golden Rule:** **Never use an LLM for allergy, interaction, or dose-ceiling checks.** LLMs suffer from both false negatives (missing fatal interactions) and alert fatigue (flagging trivial theoretical warnings). All safety checks must be **100% deterministic** on canonical `generic_salt_id` + `drug_class_id`.

### Tiered Rollout (Safe & Realistic for a Solo Founder)
1. **MVP (Deterministic Zero-License Checks — High Impact, Low Effort):**
   - **Exact Salt & Drug-Class Allergy Check:** Map allergies (`Penicillin`, `Sulfa`, `NSAIDs`, `Cephalosporins`) to ATC/SNOMED drug classes. If patient is allergic to *Penicillin* and draft contains *Augmentin* (`Amoxicillin + Clavulanic Acid`), show a **blocking RED banner** requiring explicit override reason.
   - **Duplicate Ingredient Check:** Huge real-world problem in India due to branded FDCs! Catch accidental double-paracetamol (e.g., *Dolo 650* + *Combiflam* or *Sinarest*) by decomposing every brand into its `generic_salts[]` and summing active ingredients.
   - **Schedule H1 / X Badge:** Display red `[H1]` / `[X]` tags on Rx screen; for Schedule X, automatically prompt duplicate print.
   - **Basic Adult Max-Daily-Dose Sanity Table:** Curate a small, verified JSON table of max daily doses for the top 200 OPD molecules (e.g., Paracetamol ≤ 4,000 mg/day adult; Metformin ≤ 2,550 mg/day) + flag missing **patient weight** whenever a pediatric (`age < 12`) syrup/drop is prescribed.
2. **V1 (Commercial DDI Engine — Once Paying Clinics Fund It):**
   - License **DrugBank Clinical API** or **CIMS India API** to run salt-level Drug-Drug Interactions (`Major / Contraindicated` only by default—suppress `Minor` to prevent alert fatigue!).
   - Keep DDI alerts strictly framed as *"Informational reference — doctor exercises independent clinical judgment"* (see `07-compliance-and-security.md` on CDSCO SaMD boundaries).

---

## 4. Opinionated Recommendation

- **Recommended Approach:**
  - **Pilot / MVP:** Build your drug master on **NRCeS CDCI / SNOMED CT India Drug Extension** (canonical generics/salts + ATC class mapping) + a **manually verified, pharmacist-reviewed Top-3,000 Indian OPD Brand CSV** (seeded via licensed startup API like DrugSetu after contract provenance check, or curated with your pilot doctor's specialty + local pharmacy wholesaler list) + `pg_trgm`/`dmetaphone` fuzzy matcher + deterministic allergy/duplicate-salt/max-dose rules.
  - **V1 (Post-Seed / 20+ Paying Clinics):** Upgrade to a **CIMS India** or **DrugBank Clinical** commercial license for full DDI coverage and automated monthly Indian SKU/banned-FDC updates.
- **Fallback:** If a doctor prescribes a niche local brand absent from your 3,000-brand pilot table, allow a 1-click **"Add Custom Brand to My Clinic"** flow (brand + salt + strength + form) so it never blocks a live consultation and immediately feeds future autocomplete.
