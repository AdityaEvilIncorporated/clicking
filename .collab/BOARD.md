# Board (orchestrator edits only)

Finished tasks up to T-048: `archive/BOARD-v1.md`. The full list, order and model for each task: `PLAN.md`.

The owner's order (2026-12-24 12:54 IST): the scribe, WhatsApp and the feature switches first, then the other large tasks, then the small ones.

## In progress
- (none)

## Waiting for a free place, in this order (D-052: the scribe is in the first launch)
- The production start: Parts A–D complete (`msgs/to-owner/20261225-go-live.md`); Step E (add Clinic #1) next with owner
- T-121: Four checks on the real server; the 30-minute load test failed on speed for 12 clinics on 25 December; this server stays for clinics 1 and 2 (D-059)
- Clinics 1 to 5, one at a time: `docs/ONBOARDING.md` (Antigravity guides the owner)
- T-125, accuracy of medicines and notes, the owner's first wish: `reports/T-125-next.md` (Antigravity from 25 December)
- From 25 December Antigravity goes on and holds the lease: `msgs/done/20261225-HQ-handover.md`
- T-150: Stay signed in (30-day rolling clinic sessions, persistent-cookie test, /login auto-redirect, admin stale-2FA verify & enroll reload soft-lock fix) — owner: cc (waits for Claude)
- T-152: Wire "Repeat Rx" from Patient Profile & add Fee Tally `loadSeq` date-switch guard — owner: cc (waits for Claude)

## Review
- T-146: A clinic uploads its own medicines (PR #196 open; Antigravity built, Claude reviews and merges)
- PR #63: Draft legal pack (stays open for lawyer review)

## Blocked (not opened until what they need is there)
- T-130 (autopay against Cashfree's test mode): AnAtom's Cashfree account
- The pharmacist's signature on the medicine list (D-054, can come later)
- The first real recording: a passed score (25 December: not passed, `reports/T-125-score.md`; next on new recordings), the paid Google key, the owner's word that agreement and consent are in use, a Hindi speaker's check of the consent words
- T-098: T-139 and the new screens
- Publishing the legal pages: the lawyer

## Done since v1.0.0 planning
- T-125, 3.8-flash-opt: Gemini 3.8 Flash thinkingLevel LOW (~45% cheaper), Vertex PROHIBITED_CONTENT inline-prompt fallback, eval normalizer & formulary dedup (PR 201); c041–c060 unsealed for diagnostics so consult61–consult80 unseen holdout required before Clinic #1
- T-125, words-in-app: words-first audio extraction, tak max-cap, unmatched heardName, and owner importer fixes (PR 199)
- T-125, form & draft: invalid frequency/route/duration strings recover as null instead of dropping the visit, and formulary form/spoken-qualifier alignment (PR 200)
- T-151: fix 6 production UI/wiring bugs from audit + review follow-ups (PR 198)
- T-149: scrub stored Rx PDFs, share tokens, and old bookings on patient erasure (PR 197)
- T-148: post-sign-in cross-role redirect goes to the signed-in role's home instead of NotYourPage (PR 195)
- T-147: fix QR check-in E2E mock race on other-clinic info route (PR 194)
- T-125, spelling: deterministic post-extraction brand spelling fix against formulary and common brands (PR 193)
- T-125, notes: the scribe writes only what the doctor said (PR 185, after v1.1.0)
- T-147: the QR number stays on the phone, and the front desk takes the fee of anyone in the queue (PR 181)
- T-125, scores: the scribe reads more, all 40 recordings scored, gate not passed (PR 179)
- T-145: The clinic's owner downloads all data (PR 174)
- Enter never adds a similar medicine; the admin shows where files are kept (PR 175)
- T-058: Soma's name, logo and icons everywhere (PR 172)
- A medicine without its salt can be approved, and says what was not checked (PRs 171, 173, D-057)
- T-143: The rehearsal's small faults (PR 170)
- The clinic sign-in asks for the authenticator code (PR 169)
- T-144: A copied dose stays marked until the doctor confirms it, on the server too (PR 166)
- T-077, second round: ready, as far as a copy can show (PR 167)
- T-142: Unpaid visits are due bills, prescriptions save themselves, any patient can be billed (PR 164)
- T-141: Real data stays real, own signatures, doses, the score's way in, cut-off recordings (PR 163)
- T-077: Launch rehearsal: 23 faults, the verdict was not ready (PR 162). The parts that failed are repeated on a fresh copy
- T-059: The sites and the API are protected against ordinary abuse (PR 160)
- T-133: Automatic WhatsApp one click away, off for every clinic (PR 159)
- T-095: Google for one or two consenting clinics, switched off; patients are told that its staff may listen to a flagged recording (PR 158, D-056)
- T-139: The production release runs on the Mumbai server; the start with real data deletes the made-up data once (PR 154)
- T-116: The last old screens and wording (PR 157)
- T-136: No readable trace of a deleted recording (PR 156)
- T-140: Medicines found the way doctors say them, the list credited (PR 155)
- A page that fails says so; pages opened while signed out lead to the sign-in and back (PR 153)
- T-125: The scribe can be tried on a marked test system (PR 151)
- T-057: The real medicine list of 15 December 2026 is read (PR 149)
- T-138: The consent notice names Google; older agreements no longer count (PRs 148, 150)
- T-122: The scribe drafts in one step from sound, not scored yet (PR 146)
- The patient's PDF opens when files are kept in the database (PR 147)
- T-132: Autopay one click away (PR 142)
- T-126: The invitation email, "Your name" for everyone (PR 144)
- T-134: Vitals reach the doctor, the prescription reaches the patient (PR 141)
- T-135: One clean front desk and one menu on every screen (PR 139)
- T-137: Only real switches in the admin (PR 138)
- T-131: "500mg" without a space is a strength (PR 136)
- T-129: Separate accounts for doctors and the front desk; the invitation is the only way in (PRs 135, 137)
- T-124: WhatsApp switch in the admin, message state on the doctor's screen (PR 133)
- T-128: The same medicine under two names, and doses that can't be added up (PR 127)
- T-113: Autopay for each clinic, with a stand-in payment company (PR 125)
- T-127: Abandoned recordings wiped after 3.5 minutes (PR 124)
- T-123: Old records stay readable when a feature is off (PR 122)
- T-057: Medicine list upload and pharmacist's sheet (PR 121)
- T-063: The Mumbai server, live with made-up data (PRs 91, 112). What is left to try there is in T-064 and T-121
- T-117: Less database and processor work per call (PR 119)
- T-093: Consent seen, given and withdrawn; allergies kept at check-in (PR 118)
- T-105 with T-074: New look, admin; clinic details, staff and invitations from the admin (PR 117)
- T-068: Clean repo, format check, new plan
- T-086: Four vitals bugs fixed (PR 64)
- T-065: Consent enforced on the server for all voice features (PR 73)
- T-080: Safe errors and logs (PR 70)
- T-081: Safe QR check-in (PR 72)
- T-082: Remove staff and change roles (PR 71)
- T-083: Admin sign-in fixes (PR 68)
- T-051: Lab orders, samples and results (PR 77)
- T-067: Current Google AI models (PR 75). The live comparison needs the owner's key
- T-069: Admin split into one file per section (PR 76)
- T-075: New look, foundation (PR 81)
- T-070: Admin access levels and history (PR 89)
- T-072 with T-114: Feature settings; registration details for each owner (PR 107)
- T-073: Admin templates and payments (PR 106)
- T-100: New look, front desk (PR 101)
- T-118: The API on the Mumbai server, tested on a local copy (PR 105)
- T-062: Website and legal pages, edited in the admin (PR 104)
- T-101: New look, consultation (PR 98)
- T-102: New look, patients and lab (PR 99)
- T-119: The reason for a duplicate medicine is required and saved (PR 103)
- T-103: New look, billing (PR 102)
- T-094: Each clinic's own price and features (PR 96)
- T-071: Content store (PR 97)
- T-115: Cash paid out, payment at check-in, full collections (PR 94)
- T-111: New look, settings (PR 92)
- T-106: New look, public and patient pages (PR 93)
- T-104: New look, sign in, home, overview (PR 88)
- T-107: Desk QR (PR 87)
- T-109: New look, appointments, templates, reminders (PR 86)
- T-097: Cash and UPI payments (PR 84)
- T-099: Patient search (PR 83)
- T-110: One rule for queue tokens (PR 78)
- T-112: Recording with Postgres files (PR 79)
- T-088: Prescription records that stay correct (PR 82)
