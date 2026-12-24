# Plan: Soma, from v1.0.0 to 10-15 paying clinics

Approved by the owner on 2026-12-24 (D-038). The v1.0.0 pilot plan is in `archive/PLAN-v1.md`. Product laws: `AGENTS.md` Part A. Decisions: `DECISIONS.md`. Architecture: `docs/ARCHITECTURE.md`.

## Rules for this plan
- A task starts only when everything it needs is merged and no running task shares its files (owner, 2026-12-24). Waiting tasks are not opened.
- At most four build threads at once, and one thread for neighbouring tasks on the same files: T-105 with T-074, T-072 with T-114, T-064 with T-084 (owner, 2026-12-24: tasks use too much).
- Tasks that run at the same time never share files. Each task file lists what it may touch.
- Migration numbers are reserved. Patient: `0018` T-099, `0019` T-110, `0020` T-088, `0021` T-072. Control: `0014` T-070, `0015` T-071, `0016` T-094, `0017` T-073, `0018` T-113, `0019` T-114.
- Made-up data only until the owner confirms the pilot agreement and consent flow are live.
- No fixed prices anywhere: each clinic has its own deal (D-034). Total running cost stays within the limit in D-035.
- Safety checks can never be switched off (D-037).

## Which model does what (owner, 2026-12-24, D-040)
- **Opus 5.6** (`claude-opus-5-6`): patient safety, privacy, sign-in and access, database changes, voice prescriptions, billing maths, final review.
- **Sonnet 5.6** (`claude-sonnet-5-6`): well-specified screens, ordinary features, tests and documents.
- **Haiku 5.5** (`claude-haiku-5-5`): renames, copying, wording, formatting, board updates.

Every task passes the same tests and the same Opus review, whichever model wrote it. A task that fails its checks comes back to HQ, who splits it, writes it more clearly or gives it another model. Nothing switches model by itself. A Sonnet or Haiku task that turns out to need a change to safety, privacy, access, the database or money stops and reports it.

## Order from 2026-12-24 (owner: large work first, then small)
1. **Now, before anything new:** the ten faults of the two-account test: T-129 (separate accounts, real doctors to choose), T-134 (vitals, PDF, patient link), T-135 (one menu, clean front desk). Then T-131 ("500mg"), T-124, T-064 with T-084 (backups before any real data), T-122's last part (the scribe in one step). T-057, T-113, T-123, T-127, T-128, T-056 (feature switches), T-053 (WhatsApp, off by default) and T-122 (scribe, without the live Google run), T-105 with T-074 (new admin) T-093 (consent) and T-117 (fewer queries) are done.
2. **The scribe, for the first launch (D-052):** T-122's last part, T-125, T-138, T-136, T-095. Beside it, what the first two clinics need: T-116, T-139 with T-121, T-059, then T-077 and the release.
3. **Then:** T-133, T-087 with T-066, T-054, T-085, T-130.
4. **Small, last:** T-058, T-060, T-089, T-090, T-091, T-092, T-098.

At most four build threads at once.

## Step 1: safe foundations
| Task | Model | What | Needs |
|---|---|---|---|
| T-068 | - | Clean repo, format check, new plan | done with this change |
| T-080 | Opus 5.6 | Safe errors and logs | T-068 |
| T-065 | Opus 5.6 | Consent enforced on the server for all voice features | T-068 |
| T-081 | Opus 5.6 | Safe QR check-in | T-068 |
| T-082 | Opus 5.6 | Remove staff and change roles | T-068 |
| T-083 | Opus 5.6 | Admin sign-in fixes | T-068 |
| T-069 | Opus 5.6 | Split the admin into one file per section | T-068 |
| T-067 | Opus 5.6 | Current Google AI models, compared on made-up consultations | T-068 |
| T-051 | Opus 5.6 | Lab: orders, samples, results | T-068 |
| T-097 | Opus 5.6 | Cash and UPI payments that add up: split, part payment, change, day close | T-068 |
| T-063 | Opus 5.6 | Working preview on the Mumbai server (`docs/HOSTING.md`) | server created; T-080 for the last part |
| T-118 | Opus 5.6 | Try the API on the Mumbai server, to avoid the $5 plan | T-063 |
| T-117 | Opus 5.6 | Less database and processor work per call, before the first clinic | T-070, T-118, T-072 |
| T-121 | Opus 5.6 | Use the API on the Mumbai server instead of the $5 plan | T-063 on the real server, T-118, the owner's yes |
| T-064 | Opus 5.6 | Backups on the server, restore proven, GitHub check without a key | T-063 |
| T-112  | Opus 5.6 | Voice recording works with files kept in Postgres | T-065 |
| T-084 | Opus 5.6 | Audio cleanup proven when deployed | T-063 |
| T-059 | Opus 5.6 | Web protection: headers, limits, origin check | T-063 |
| T-139 | Opus 5.6 | The production release runs on the Mumbai server, with T-121's code | T-064, T-118 |
| T-070 | Opus 5.6 | Admin access levels and audit | T-069 |
| T-071 | Opus 5.6 | Content store for editable text | T-069 |
| T-094 | Opus 5.6 | Each clinic's own price and features | T-070 |
| T-093 | Opus 5.6 | Consent and withdrawal screens | T-065, T-100, T-120 |

## Step 2: complete product
| Task | Model | What | Needs |
|---|---|---|---|
| T-075 | Sonnet 5.6 | New look, foundation: colours, fonts, controls, animations, name and logo slot | T-069 |
| T-107 | Sonnet 5.6 | Desk QR code that scans (before any clinic uses QR check-in) | T-081 |
| T-110 | Opus 5.6 | One rule for queue tokens, and QR arrivals shown at once | T-081 |
| T-115 | Opus 5.6 | Cash paid out, payment at check-in saved, full collections for the owner | T-097 |
| T-100 | Sonnet 5.6 | New look: front desk | T-075, T-099, T-107, T-110, T-115 |
| T-101 | Opus 5.6 | New look: consultation (replaces T-076) | T-075, T-065 |
| T-119 | Opus 5.6 | Keep the reason for a duplicate medicine | T-101 |
| T-102 | Sonnet 5.6 | New look: patients and lab | T-075, T-051, T-099 |
| T-109 | Sonnet 5.6 | New look: appointments, templates, reminders | T-075 |
| T-103 | Sonnet 5.6 | New look: billing and cash drawer | T-075, T-115 |
| T-120 | Opus 5.6 | Front desk: cash and UPI together, allergies kept whole | T-100, T-103, T-072 |
| T-104 | Sonnet 5.6 | New look: sign in, home, overview (replaces T-055) | T-075, T-082 |
| T-111 | Sonnet 5.6 | New look: settings, features and plan | T-075, T-082 |
| T-105 | Sonnet 5.6 | New look: admin | T-075, T-070 |
| T-106 | Sonnet 5.6 | New look: public and patient pages | T-075, T-081 |
| T-116 | Sonnet 5.6 | One menu on every screen, and the last wording | T-100 to T-103, T-109, T-111 |
| T-058 | Haiku 5.5 | Soma name and logo everywhere, AnAtom on bills | T-116 |
| T-099 | Opus 5.6 | Patient search that finds every patient | T-080 |
| T-062 | Sonnet 5.6 | Website and legal pages, edited in the admin (publishing the legal texts waits for the lawyer) | T-071, T-106 |
| T-087, T-066 | Opus 5.6 | Health store; event processing, and closing open live-update connections when someone loses access | T-080 |
| T-072 | Opus 5.6 | Feature settings that are saved (GSTIN, UPI ID, fees) | T-094 |
| T-073 | Sonnet 5.6 | Admin: templates and payments | T-094 |
| T-122 | Opus 5.6 | The AI scribe works from end to end | T-065, T-067, T-101, T-112 |
| T-053 | Opus 5.6 | WhatsApp for clinics, sent by itself | T-065, T-072 |
| T-056 | with T-105 | Switch any feature on or off for a clinic | T-094, T-072 |
| T-123 | Opus 5.6 | Old records stay readable when a feature is off | T-056, T-120, T-122, T-053 |
| T-124 | Sonnet 5.6 | WhatsApp switch and message state on screen | T-053, T-105 |
| T-113 | Opus 5.6 | Autopay for each clinic, from its own deal | T-073, T-094, T-105 |
| T-074 | Sonnet 5.6 | Admin: clinics and their owners | T-070 |
| T-057 | Opus 5.6 | A real Indian medicine list | T-070 |
| T-134 | Opus 5.6 | Vitals reach the doctor, the prescription reaches the patient | T-128 |
| T-135 | Opus 5.6 | One clean front desk and one menu | T-129's branch |
| T-137 | Sonnet 5.6 | Only real switches in the admin | T-124's thread |
| T-136 | Opus 5.6 | No readable trace of a deleted recording | T-064, T-122 |
| T-131 | Opus 5.6 | "500mg" without a space is a strength | T-128 |
| T-132, T-133 | Opus 5.6 | Autopay, then automatic WhatsApp, one click away | T-113, T-124 |
| T-130 | Opus 5.6 | Autopay tried against Cashfree's test mode | T-113, the owner's Cashfree account |
| T-127 | Opus 5.6 | Delete abandoned recordings well inside five minutes | T-117 |
| T-126 | Opus 5.6 | Email the invitation | T-105, T-074 |
| T-125 | Opus 5.6 | The scribe on the test site, its tests in CI | T-122 |
| T-060 | Sonnet 5.6 | Operations screen | T-070 |
| T-054 | Opus 5.6 | Signed database access context | T-082 |
| T-085 | Opus 5.6 | Patient erasure, and how long unconfirmed QR check-ins are kept | lawyer's retention answer |
| T-088 | Opus 5.6 | Prescription records: the approving doctor's own registration, PIN safety, override reasons | T-080, T-082 |
| T-114 | Opus 5.6 | Registration details for each owner (before any clinic with two owners) | T-088, T-111 |
| T-089, T-090 | Sonnet 5.6 | Alerts, support instructions for AI agents | T-087 |
| T-138 | Opus 5.6 | The consent notice names Google, and an old agreement counts nowhere | T-093, T-134 |
| T-136 | Opus 5.6 | No readable trace of a deleted recording | T-064, T-122 |
| T-095 | Opus 5.6 | Google AI for one or two consenting clinics (D-033, D-052) | T-125, T-138 |

## Step 3: polish and launch
T-091 shared error codes on every screen, and patient search text out of the last addresses (Sonnet 5.6, runs alone), T-092 support desk (Sonnet 5.6), T-098 smooth under heavy use (Sonnet 5.6 measures, server fixes go to Opus 5.6), T-077 launch rehearsal (Opus 5.6), T-078 release v2.0.0 (HQ). The owner then deploys production (D-020).

## After launch
T-050 pharmacy (owner: can wait), T-049 paper scan, T-052 analytics and branches, T-079 message wording.
