# Board (orchestrator edits only)

Finished tasks up to T-048: `archive/BOARD-v1.md`. The full list, order and model for each task: `PLAN.md`.

The owner's order (2026-12-24 12:54 IST): the scribe, WhatsApp and the feature switches first, then the other large tasks, then the small ones.

## In progress
- T-125: The scribe can be tried on a marked test system (PR 151, reviewed)
- T-116: The last old screens and wording, with the small faults of the repeated two-account test
- T-139 with T-121: The production release runs on the Mumbai server
- T-136: No readable trace of a deleted recording
- The two-account test passed on `b5390bb`. The owner updates the server once T-125 and T-116 are in

## Waiting for a free place, in this order (D-052: the scribe is in the first launch)
- T-140: Medicines found the way doctors say them, the list credited (medicine list thread)
- T-095: Google for one or two consenting clinics (after T-125)
- T-059: Web protection
- T-077: Launch rehearsal, then the release to `main` and its tag (HQ). Only the owner deploys production
- T-133: Automatic WhatsApp one click away (not needed by the first two clinics)

## Review
- (none)

## Blocked (not opened until what they need is there)
- T-130 (autopay against Cashfree's test mode): AnAtom's Cashfree account
- Loading the real medicine list on the server: the owner's server update. The pharmacist's signature can come later (D-054)
- The first real recording: the score (25 December, about 13:40 IST), the paid Google key, the owner's word that agreement and consent are in use, a Hindi speaker's check of the consent words
- T-058: runs alone after T-116
- T-098: T-139 and the new screens
- Publishing the legal pages: the lawyer

## Done since v1.0.0 planning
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
