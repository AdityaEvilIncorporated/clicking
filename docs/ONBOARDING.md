# Taking in the first five clinics

For whoever guides the owner (Antigravity from 25 December 2026, with Claude back on 30 December). One step at a time: say the step, wait for the owner, check it, go on. Clinic names, prices and signed papers never go into this repository; call them clinic 1 to 5 here.

Nothing here is legal advice, and no lawyer has read the drafts. The sizes, dates and waiting times marked "our advice" are suggestions; the owner decides.

## Before clinic 1

1. The load test passed, or the owner chose what to do after it failed (below).
2. Clinic 1 has signed (steps 1 and 2 below), and the patient consent is in use. Only then `start-real.sh`: it makes the owner type exactly that. Then v1.1.0 goes live ([DEPLOY.md](DEPLOY.md), "The very first release"), the medicine list is uploaded, and a second Super Admin can sign in.
3. The daily backup check ran green once against the live server, and the alarm email arrives.
4. A person who reads Hindi well checked the consent words.
5. The owner chose: start clinic 1 now with typed prescriptions, or wait for the scribe. Our advice: start typed. The scribe can be switched on later without a new setup.

### If the load test fails

**The load test failed on 25 December, on speed only** (`e2-micro`, 12 clinics at twice their average, 30 minutes): no foreign rows, 3 failed calls of 2,533 (pieces of a recording, 504); 95% of the screens opened within 4.8 s (reception) and 8.5 s (consultation), the limit is 1 s. Half of them opened within 0.5 s.

The owner keeps this server for clinics 1 and 2 and moves to `e2-small` before the third (D-059). The rest of this part is for a repeat of the test, which is only possible before real data starts.

It loads the server with **twice** the average of 12 clinics. A failure on speed alone is not a fault in the product, and one clinic is a small part of that load.

- `foreign rows seen` above 0: **stop everything**, don't go live, and write it to Claude. One clinic may be seeing another's data.
- `failed calls`: don't go live. Keep the last 30 lines and `sudo soma-check` for Claude. Run it once more to see if it repeats.
- Only too slow: let the owner choose. (a) The bigger server `e2-small` now, which may use twice the processor: Google shows the new monthly price before the owner confirms, and Soma is off for a few minutes. Then run the test again. (b) Run it again on this server with `--pause 18000`, the average of 12 clinics. If that passes, start with clinics 1 and 2 on this server, and take the bigger one before clinic 3. The commands are in `.collab/msgs/to-owner/20261225-go-live.md`, part A1.

## For every clinic

### 1. Collect (a call or a visit)

| What | For |
|---|---|
| Clinic name, address, city, phone, opening hours | Letterhead, agreement |
| Each doctor: name, qualification, registration number and council | They stand on every prescription |
| The owner's own email address, and one for each staff member | Every person has their own account. No shared logins |
| Consultation fee, how patients pay, whether they split or pay later | Features and settings |
| Logo as a picture; the paper they print on; the margins, if it is printed paper; a printer that works | Letterhead |
| The 100 to 200 medicines they write most | Templates and Formulary |
| Patients a day; computers and phones at the desk and with the doctor; the internet, and a phone hotspot as a spare | Load, and the first day |
| Price, setup fee, start date, support hours | The deal and the agreement |

Ask for no patient data. A clinic that mostly treats children is not a good first one (our advice).

### 2. Agreement, signed before any real patient

The clinic can agree online instead (T-182): do step 3, and skip the maker and the signatures below. What the clinic is told stays the same.

- Make it with the agreement maker (`clinic-agreement-maker.html` in the project's files). It works offline.
- Terms: no free trial, monthly price from day one, the price is confidential, terms may change with notice, the clinic can download its data and leave.
- The doctor initials what Soma does **not** check until a pharmacist has signed the list: allergy by group (a penicillin allergy raises no alert for Augmentin), highest daily dose, legal schedule, one medicine under two salt names.
- The clinic is told in writing that no lawyer has read the papers.
- Recording, dictation, automatic WhatsApp and autopay stand under "later", without a date or a charge.
- The clinic and AnAtom both sign. The owner then says in their own words that the agreement and the patient consent are in use for this clinic.

### 3. Set it up in the admin (admin.soma.anatomlabs.in)

1. **Clinics → Add clinic**: name, city, owner's name and email, base plan, starting features.
2. Open the clinic. **Deal and billing**: its own price. Put **Billing and Invoices** in the deal if it needs split payments, refunds or bills.
3. **Features**: front desk, billing, templates, vitals, QR check-in, follow-ups; appointments or lab only if they asked. Keep **Voice prescription**, **Quick Dictation** and automatic WhatsApp off.
   Then, on the same page, **Agreement**: read what the owner will see and press **Ask the owner to agree** before the owner signs in for the first time. The clinic opens when they have agreed (T-182) and their first payment is in (T-188): by UPI or card in Soma, or recorded by you under Payments. To let them start before paying, save a trial in the deal. This takes the place of the printed agreement for clinics that agree online.
4. **Team**: the invitation goes to the clinic's owner by email. The doctor-owner then invites the front desk from **Settings → Team**. That is the only way a front desk account is made.

### 4. The clinic's own part (30 minutes, together)

In **Settings**, signed in as the clinic's owner:

1. **Clinic**: address and phone. **Doctor and signature**: registration number, signature. **Letterhead**: paper, margins, logo. Each doctor sets their own after signing in. **Two-step sign-in**: on for the owner.
2. **Feature settings**: the fee, the token letter, days until the follow-up. With several doctors: a fee for each in **Team**, and the days and times of each in **Appointments → Appointment hours**. A doctor can also set their own under **My hours**. With two clinics of one owner and a doctor in both, set the hours in each: the booking page then lets the patient choose the clinic.
3. **Consent card** in the right language. Print it for the desk.
4. **Templates**: their usual medicines, at least the first 30 before day one.
5. **QR Check-In**: print the desk QR and scan it with two phones.
6. Print one prescription on their paper with a made-up patient called "Test". Hold it to the light over the old one: the text must clear the printed header. Then cancel that visit, so it doesn't count in the day's money.

### 5. The first day (be there, or on the phone)

- Before opening: `/api/health` says ok, everyone can sign in with their own account, one test print.
- Keep the paper book running next to Soma for the first two weeks (our advice).
- Watch the first five patients: consent asked and not ticked in advance, check-in, payment, prescription read by the doctor before **Approve**, print.
- "Not checked" beside a medicine is correct. The doctor decides.
- Leave [PILOT.md](PILOT.md) section 4 printed at the desk: what to do when something stops.
- At closing: the day close matches the cash in the drawer, and nothing stands under **Visits without a bill** that was paid.
- In the evening: `sudo soma-check` has 0 failed, and the newest backup is under 7 hours old.
- Write each problem as one line without patient details. Anything about a wrong medicine, someone else's data or missing money goes to the owner at once, and that part stops.

### 6. When to take the next one (our advice)

Five working days in a row with: the day close right every evening, no open problem about medicines, data or money, backups green, screens that open in about a second, and a doctor who says they would go on. Clinic 1 gets two full weeks. Take one clinic at a time, not two in one week.

## What changes from clinic to clinic

| Clinic | Before you take it |
|---|---|
| 1 | Everything under "Before clinic 1" |
| **2** | **The owner decides first (below)** |
| 3 | A lawyer's review of the terms, the data agreement and the privacy policy. A decision on a company. A current account in the business's name. **The bigger server `e2-small` (D-059).** Think about autopay (Razorpay, T-180) |
| 4 | A registered pharmacist signed the medicine sheet, if at all possible. A second person who can answer the phone |
| 5 | The load test again on a test copy if screens became slower; a look at the month's cost |

### The owner's decisions before clinic 2

1. **Legal advice.** On 24 December 2026 the owner chose *one* clinic without a lawyer. A second one goes beyond that, so it needs a new decision. Cheapest way: one paid 30-minute call on the five questions in the legal plan, answers in writing.
2. **A company form.** AnAtom Labs is a sole proprietorship: a claim can reach the owner's own savings. Look at a one-person company or an LLP after clinic 1 or 2, at the latest before clinic 3. Autopay and clinics' agreements must be renewed if the business changes, so earlier is less work.
3. **The bank account.** A personal account was accepted for clinics 1 and 2 only.
4. **The server.** Is it fast enough with clinic 1 at its busiest hour? Look at `sudo soma-check` and ask the clinic.
5. **Paid Google** for the scribe is allowed for at most two clinics (D-056), only after its test is passed and the clinic and its patients agreed to the new notice.
6. **The money.** Google's welcome credit ends on 23 February 2027. From then on only the monthly credit helps. Check the bill before and after.
