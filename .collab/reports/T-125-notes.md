# Report T-125, notes: CC, 2026-12-25

**In short:** The scribe no longer writes a diagnosis the doctor did not name, or advice that was only a patient's question. **Not in v1.1.0.** The v1.1.0 scribe still can, on the made-up recordings: one more reason it stays off for real patients.

## What was wrong
The 95.5% and 88.9% scores are for medicines only. The notes were never scored. I compared the saved notes with the scripts by eye (40 clean, 40 noisy; one reader, not a formal score):

| Note | Result before the fix |
|---|---|
| Follow-up days | 38 of 40 right, clean and noisy; the other 2 each time left empty |
| Diagnosis | clean 3 of 24, noisy 2 of 20 never named by the doctor (hypothyroidism from "TSH 9.4"); about 10 that were named are missing on clean |
| Advice | mostly right, shortened; 2 clean visits got none; noisy c013 said "use warm mustard oil" where the doctor refused it |
| Tests | done and ordered tests are mixed; clean c013 listed another patient's ECG |
| Complaints | mostly right; noisy c025 "fever for 3 years" (a 3-year-old, one day), noisy c038 "ah, thakawat" |
| Letters | 3 clean notes in Hindi, Urdu or Gujarati letters |

## Changed (`packages/scribe/src/notes.ts`, plain code, no AI)
- A diagnosis stays only when every word of it is in the doctor's quote, and the quote is not a question and does not rule it out.
- Advice is left out when the quote is only a question or the patient's promise, or when the doctor said no and the note says yes.
- A test is left out when the quote is an errand for the staff ("slip counter pe de do").
- A note in other letters becomes the doctor's words, when those are in Roman.

## Checked on the saved answers, no new Google calls
On the 80 recordings these are all the notes that went: all 5 unnamed diagnoses, the mustard oil, the ECG, and one "strict diet control" that the patient promised. The notes of clean c024 and c034 are in Roman letters now. One right diagnosis went too: clean c034 "pinworm", written in Hindi letters. Medicine lines are the same. The rules were written after reading these recordings, so new ones may show other cases.

## Not fixed
- Tests already done still stand beside the ordered ones.
- Misheard complaints, "sweets" for "fried food" (c030), notes the model leaves out, and clean c037, which is still in Gujarati letters because its quotes are not in Roman.
- There is no field for findings (BP, temperature).

## For HQ
- **Proposal, the owner decides:** score the notes as well before the scribe can be switched on. Suggested: 0 diagnoses the doctor did not name, 0 advice the doctor did not give, and follow-up days never wrong (empty is allowed). It needs an answer sheet: the owner's 40 have advice and follow-up, but no complaints, diagnoses or tests. The gate is unchanged here.
- LESSONS: a quote that is really in the recording does not prove the note. "TSH 9.4 aa gaya hai" was a true quote under an invented diagnosis.
- Where the accuracy work stands and the next step: `T-125-next.md`.
- Raw notes: `/mnt/project-files/scribe-compare/` (`notes-*.jsonl` before, `n2-*.jsonl` after, `show.py` prints script and notes side by side).
