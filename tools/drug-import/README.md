# @clinic-os/drug-import (T-008, T-057)

Reads medicine lists. Never scrape 1mg/PharmEasy (AGENTS A1.4, docs/05).

## The real list: Common Drug Codes for India (CDCI)
In the shared database: admin > AI and connections > Medicines. A Super Admin chooses the unzipped
text files, sees what changes, makes the list live, and can go back. For a clinic that keeps its own
database, the same steps from a computer:

```bash
# The migration owner of that database. Without --activate it only uploads.
PATIENT_OWNER_DATABASE_URL=... pnpm --filter @clinic-os/drug-import run import \
  --cdci /path/to/unzipped/folder --release 2026-12-15 [--activate]
```

- **Never commit CDCI files.** `sample/cdci/` is made up. The licence is CC BY 4.0, for use within
  India, and asks for a credit line: `.collab/reports/T-057-real-list.md`.
- The file and column names are in `src/cdci-columns.ts` and nowhere else. They match the
  release of 15 December 2026. A different heading stops the import and names the heading.
- A line that can't be read safely is listed with the reason and left out. Nothing is guessed.
- CDCI has no legal schedule, allergy group or highest daily dose. They come only from the sheet a
  registered pharmacist signs (`src/review.ts`). Until then the doctor sees "Not checked for ...".
- `src/bench.ts` measures search with 100,000 made-up brands.

## The made-up sample, for local work

```bash
pnpm --filter @clinic-os/drug-import run import
```

It refuses to run once a real list is live.

The files in `sample/` are **synthetic test fixtures, not clinical guidance**: real brand names
appear only as names; compositions, strengths, schedules and max-dose limits are made up for
tests. Real max-dose limits come from a pharmacist-reviewed table (D-015).

## Formats of the sample (`#` lines are comments)
- salts: `cdci_code,salt_name,drug_classes,max_daily_mg` (classes `;`-separated, empty limit = no check)
- allergy groups: `allergen,covers` (`;`-separated classes or salts)
- brands: `brand_name,composition,dosage_form,schedule,manufacturer,aliases`
  - composition: `Amoxicillin 500 mg + Clavulanic Acid 125 mg`; liquids `Paracetamol 250 mg/5 ml` (stored per ml)
  - schedule: `OTC`, `H`, `H1`, `X`; aliases: known ASR mishearings, `|`-separated
  - every salt must be in the salt file

The import validates everything first (every bad line is listed), then upserts in one
transaction. Re-running is safe. Rows missing from a new file are not deleted.
