# @clinic-os/drug-import (T-008)

Loads the global drug master: an NRCeS CDCI / SNOMED CT India-style **salt file**, an **allergy
map**, and a **brand CSV**. Never scrape 1mg/PharmEasy (AGENTS A1.4, docs/05).

```bash
# Synthetic sample files (committed), into the local dev patient database:
pnpm --filter @clinic-os/drug-import run import
# Real files, added later by the owner, once per patient DB (shared and each BYO; D-024).
# PATIENT_OWNER_DATABASE_URL = that DB's migration owner role:
PATIENT_OWNER_DATABASE_URL=... pnpm --filter @clinic-os/drug-import run import -- \
  --salts salts.csv --allergies allergy_groups.csv --brands brands.csv
```

The files in `sample/` are **synthetic test fixtures, not clinical guidance**: real brand names
appear only as names; compositions, strengths, schedules and max-dose limits are made up for
tests. Real max-dose limits come from a pharmacist-reviewed table (D-015).

## Formats (`#` lines are comments)
- salts: `cdci_code,salt_name,drug_classes,max_daily_mg` (classes `;`-separated, empty limit = no check)
- allergy groups: `allergen,covers` (`;`-separated classes or salts)
- brands: `brand_name,composition,dosage_form,schedule,manufacturer,aliases`
  - composition: `Amoxicillin 500 mg + Clavulanic Acid 125 mg`; liquids `Paracetamol 250 mg/5 ml` (stored per ml)
  - schedule: `OTC`, `H`, `H1`, `X`; aliases: known ASR mishearings, `|`-separated
  - every salt must be in the salt file

The import validates everything first (every bad line is listed), then upserts in one
transaction. Re-running is safe. Rows missing from a new file are not deleted.
