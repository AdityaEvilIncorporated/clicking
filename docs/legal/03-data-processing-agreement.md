# Data Processing Agreement

**DRAFT, not in force. Lawyer review needed before real patients.**

Between the clinic ("Clinic", the Data Fiduciary) and AnAtom Labs, a sole proprietorship of [OWNER'S FULL LEGAL NAME], which provides Soma ("AnAtom", the Data Processor). It is part of the Terms of Service or the Pilot Agreement. It is the contract that section 8(2) of the Digital Personal Data Protection Act, 2023 requires. Until 13 May 2027 it also supports the Information Technology (Reasonable Security Practices) Rules, 2011.

## 1. What is processed

| Item | Detail |
|---|---|
| Purpose | Running Soma for the Clinic: reception, records, drafting and issuing prescriptions, billing, reminders, support |
| People | Patients, their relatives who speak during a recorded visit, clinic staff |
| Data | Identity and contact details, health data, prescriptions, bills, consent records, short-lived voice audio |
| Duration | While the account is active, then until deletion under clause 10 |

## 2. Who controls the data

The Clinic decides why and how patient data is used. AnAtom holds it for the Clinic as a business and does not own it. No one at AnAtom, including its owner, owns it or may keep it for personal use. This agreement does not take away any right of a patient.

## 3. AnAtom will

1. Process patient data only on the Clinic's written instructions, which are these documents and the Clinic's settings in the app.
2. Not sell it, use it for advertising, or train AI models with it.
3. Limit access to people who need it and who are bound to confidentiality. Support staff open patient data only when the Clinic asks, and the access is recorded.
4. Tell the Clinic if an instruction appears to break the law.

## 4. The Clinic will

1. Have a lawful basis for the data, give the notice, and collect and keep proof of consent, including for recording.
2. Get a parent's or guardian's consent for a patient under 18 where the law requires it.
3. Enter accurate data, manage its staff's access, and decide how long records are kept.

## 5. Audio and AI

1. AnAtom deletes its own copy of consultation audio when the draft is ready or fails, with a design limit of 5 minutes after Finish, or about 5 minutes after the browser's last contact. This does not cover a copy held by Google, which clause 6 describes.
2. Audio is not included in Soma's backups. Each deletion is logged without patient details.
3. The AI extracts what was said. Unspoken values stay blank and block approval.
4. If deletion misses the limit, AnAtom will delete the audio as soon as it finds it and tell the Clinic.

## 6. Location

1. Patient databases, files and backups holding real patient data are kept in India. Network traffic may pass through servers outside India on its way.
2. **Exception for AI voice features.** If the Clinic ticks the box below, Google Cloud may process recordings, dictation and the text made from them outside India, only to produce the draft prescription and for the checks in point 4. The box is empty by default, and the features stay off until it is ticked.
3. The exception applies only to a patient whose stored consent mentions processing outside India and the review and keeping of flagged recordings described below. AnAtom will use a paid Google Cloud service, never a free or trial AI service that may use the data for training.
4. Google's automatic checks may flag a recording or the text made from it. **If that happens, Google's authorised staff may review it, and Google may keep it for up to 90 days**, possibly outside India. See Google's [abuse monitoring page](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/abuse-monitoring). AnAtom may not be able to have that copy deleted sooner, including under clause 10. AnAtom tells the Clinic if Google contacts it about a flagged recording. Google may also hold a temporary copy in memory for up to [24 hours]. [CONFIRM GOOGLE SETTINGS BEFORE USE]
5. The Clinic may withdraw this at any time. AnAtom will then switch the features off. Processing already done cannot be undone.
6. AnAtom will stop these transfers if the government restricts them or sets a condition it cannot meet.
7. AnAtom will not otherwise move patient data outside India without the Clinic's written agreement.

☐ The Clinic allows AI processing outside India as described in this clause, including review by Google's staff of flagged recordings and their keeping for up to 90 days. Initials: ______ Date: ______

## 7. Security

AnAtom maintains at least: encryption in transit; encryption at rest; database rules that separate clinics; role-based access; a second sign-in check for administrators; activity logs kept at least one year; encrypted backups with restore tests; and a written incident plan.

## 8. Sub-processors

The Clinic approves the providers in the [Sub-processor list](09-subprocessors.md). AnAtom will bind them to suitable data protection terms, stay responsible for their work, and give [30] days' notice of a new one. If the Clinic has a reasonable objection that cannot be resolved, it may cancel and get a refund for unused prepaid time.

## 9. Breaches and requests

1. AnAtom will tell the Clinic about a personal data breach without delay, and within [24] hours of becoming aware. It will say what happened, whose data is involved, the likely effect, and what is being done.
2. The Clinic notifies patients and the Data Protection Board. The Rules require notice to both without delay and a detailed report to the Board within 72 hours. AnAtom will help.
3. Each side makes its own reports to CERT-In, which are due within 6 hours for listed incidents.
4. AnAtom will pass on patient requests within [2] working days and help the Clinic answer them.

## 10. Return and deletion

When the account ends, the Clinic has [30] days to export its data. AnAtom then deletes it, and backups expire within [30] more days. AnAtom keeps only what the law requires, and confirms deletion in writing if asked.

## 11. Checks

Once a year, or after a breach, the Clinic may ask for information that shows compliance. If that is not enough, it may audit with [30] days' notice, at its own cost and without access to other clinics' data.

## 12. Liability

The limits in the Terms apply. [LAWYER: confirm whether data breaches need a higher cap.] Under section 8(1) of the Act, the Clinic stays responsible to patients and the Board even when AnAtom does the processing.

## 13. Changes

AnAtom may update this agreement with at least [30] days' written notice, or sooner if the law requires it. **A change must not weaken the protection of patient data, add a new use of it, or allow new processing outside India unless the Clinic agrees in writing.** If the Clinic objects to an important change, it may cancel, export its data and get a refund for unused prepaid time.

## 14. If Soma moves to another business

AnAtom may transfer this agreement with Soma as section 15 of the Terms allows. Before any patient data moves:

1. AnAtom gives the Clinic at least [30] days' written notice, and the Clinic may refuse by cancelling. AnAtom then returns and deletes the data.
2. The new business must accept this agreement in writing, including storage in India and the audio limits.
3. A possible buyer may see counts that identify no one, but not patient records.
4. The Clinic updates its patient notice with the new name, and gets new consent where the law requires it.

Signed for the Clinic: ____________ Name, role, date: ____________

Signed for AnAtom: ____________ Name, role, date: ____________
