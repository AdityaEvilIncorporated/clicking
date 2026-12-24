# Report T-057, second part: the real medicine list. CC, 2026-12-24

**In short:** The "Flat File Package" the owner downloaded from NRCeS is the list we need. After fixes, 94,189 of its 94,587 brands load, and 398 are left out with a reason. It ran only on a local throwaway database. No file of the package is in the repo; the sample is still made up.

## What was wrong
- Our column names were guesses. They now match the release of 15 December 2026, and only those names are accepted.
- Every line ends with one more, empty cell than the headings have. The reader refused all lines.
- The list uses American names. See Safety.
- New units and wording: nanogram, microlitre, "/1 each", "mIU" (million units here, so no mg), "X anhydrous (as X)".

## Left out: 398 lines
| Lines | Why |
|---|---|
| 271 | The same medicine of the same company is listed more than once. One entry stays, so nothing is lost. |
| 95 | Its generic is not in the package's own Generic Master. |
| 21 | An amount we can't read for certain, such as "nL", "cg" or "alfa-2a" named twice. |
| 5 | One substance named twice in one tablet (two layers). |
| 3 | The substance is spelled differently in two files. |
| 2 | Its name and its generic give different strengths. New check: one of them is wrong and nobody can say which. |
| 1 | A broken line in the file. |

**Strengths, checked a second way.** The brand's full name repeats its strengths. Where both can be read (80,381 brands) they agree. The other 13,808 have a part that can't be given in mg, such as units, % or a liquid without "per ml"; the dose check says so.

`License Status` is UNKNOWN and `License Number` is empty in every row. That does not matter for the import, but the list is no proof that a brand is approved for sale. `Classification of Drugs` says "Schedule H" in 167 of 10,430 generics, far too few to use. We do not read it.

## What a doctor sees (local copy, median about 7 ms, slowest 24 ms)
| Written | Result |
|---|---|
| Dolo 650, Calpol 500, Pan D, Montair LC, Telma 40, Glycomet 500, Allegra 120, Atorva 10, Amlong 5, Zerodol SP | The right brand, filled in |
| Pan 40, Azithral 500, Ecosprin 75, Thyronorm 50, Paracetamol 500 | A choice: tablet or injection, or several companies |
| Dolo, Crocin, Combiflam, Asthalin | A choice of strengths |
| Augmentin 625 | Not certain. The list says "500 mg + 125 mg", and 250 + 125 comes before "Augmentin DUO 500 mg + 125 mg" |
| Monocef 1g, dholo 650 | The right brand first, but not certain |
| Shelcal 500, Ascoril LS, Metformin 500, Azithromycin 500 | Not in the list under that name. Only similar names |

Every medicine carries "Not checked for allergy group, highest daily dose and legal schedule" until a pharmacist signs. An allergy to a substance by its own name already blocks: "paracetamol" with Dolo 650, "amoxicillin" with Augmentin. "Penicillin" with Augmentin does **not** block before signing, nor does "salbutamol" with Asthalin (listed as salbutamol sulfate).

Size: 107 MB for the whole database, 95 MB of it this list. Reading, uploading and making it live took 11 s on Postgres with 1 GB and 1 CPU.

## Safety (please read line by line)
**`packages/safety/src/names.ts` and one line in `normalizeTerm`.** The list says "acetaminophen" and "albuterol", Indian doctors and patients say "paracetamol" and "salbutamol". Without a change, a paracetamol allergy would miss every listed brand of it, and a listed brand plus one typed by hand would not count as a duplicate. The task did not name this change.
- A fixed table of two official names, or two spellings, of the very same substance. It has no salts, hydrates, isomers or groups: those stay with the pharmacist (T-128).
- Whole words only, so "norepinephrine" is never read as "epinephrine".
- It is used on both sides of every comparison (allergy, duplicate, highest dose), so matches are added. If two names had different limits, the stricter one counts, as before.
- The import stores the Indian name, so the doctor also reads "paracetamol".
- Please have the pharmacist look over the table too.

**Names that look alike.** The search ignores the decimal point, so "12.5 mcg" and "125 mcg" were one name. Such a brand now also has the other unit in its name: "Thyronorm 12.5 microgram (0.0125 mg)".

## Pharmacist's sheet
Made from the real list with the columns of T-128: 446 substances. The first 100 rows cover 61% of the brands, 200 cover 77%, all 446 cover 91%. Without use data, "most common" means the compositions that most companies sell. One extra column, `hint_related_names_in_the_list`, shows names the list itself writes together. It is unsigned and ignored on upload. The file is in the project's folder, not in the repo: `medicine-list/pharmacist-review-sheet-2026-12-15.csv`.

## Licence (from License.txt in the package)
Copyright 2019 C-DAC, Pune. CC BY 4.0, but the text allows passing it on and building products with it **within India**. It holds some SNOMED CT content, whose use falls under the SNOMED CT Affiliate Licence. Whether each clinic needs a sublicence line stays with the legal pack (PR 63). Credit line to show on the public legal page and in admin > Medicines:

> Medicine names: Common Drug Codes for India, release of 15 December 2026, © C-DAC, Pune (National Resource Centre for EHR Standards), licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Changed by Soma. C-DAC does not warrant that it is accurate. This material includes SNOMED CT®, originally created by the College of American Pathologists. "SNOMED" and "SNOMED CT" are registered trademarks of SNOMED International.

It is **not on any page yet**.

## For HQ
- BOARD: the real list reads. Still open: load it on the test server after the server update, and the pharmacist's signature.
- Before the list goes live for a clinic: put the credit line on the two pages.
- Task: read "625" as 500 + 125 for combinations, "1g" without a space, and generic names such as "metformin 500". It changes the matcher, so it is not in this PR.
- LESSON: the CDCI list uses American names and ends each line with an extra empty cell.
