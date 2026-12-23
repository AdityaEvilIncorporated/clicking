# Plan: Soma, from v1.0.0 to 10-15 paying clinics

Approved by the owner on 2026-12-24 (D-038). The v1.0.0 pilot plan is in `archive/PLAN-v1.md`. Product laws: `AGENTS.md` Part A. Decisions: `DECISIONS.md`. Architecture: `docs/ARCHITECTURE.md`.

## Rules for this plan
- Tasks that run at the same time never share files. Each task file lists what it may touch.
- Migration numbers are reserved in the task file: patient `0016` is T-081, control `0013` is T-082.
- Made-up data only until the owner confirms the pilot agreement and consent flow are live.
- No fixed prices anywhere: each clinic has its own deal (D-034). Total running cost stays within the limit in D-035.
- Safety checks can never be switched off (D-037).

## Step 1: safe foundations
| Task | What | Needs |
|---|---|---|
| T-068 | Clean repo, format check, new plan | done with this change |
| T-080 | Safe errors and logs | T-068 |
| T-065 | Consent enforced on the server for all voice features | T-068 |
| T-081 | Safe QR check-in | T-068 |
| T-082 | Remove staff and change roles | T-068 |
| T-083 | Admin sign-in fixes | T-068 |
| T-069 | Split the admin into one file per section | T-068 |
| T-067 | Current Google AI models, compared on made-up consultations | T-068 |
| T-051 | Lab: orders, samples, results | T-068 |
| T-097 | Cash and UPI payments that add up: split, part payment, change, day close | T-068 |
| T-063 | Working preview on the Mumbai server (`docs/HOSTING.md`) | server created; T-080 for the last part |
| T-064 | Backups on the server, restore proven, GitHub check without a key | T-063 |
| T-084 | Audio cleanup proven when deployed | T-063 |
| T-059 | Web protection: headers, limits, bot checks | T-063 |
| T-070 | Admin access levels and audit | T-069 |
| T-071 | Content store for editable text | T-069 |
| T-094 | Each clinic's own price and features | T-070 |
| T-093 | Consent and withdrawal screens | T-065 |

## Step 2: complete product
| Task | What | Needs |
|---|---|---|
| T-058 | Soma name and logo everywhere | owner's logo |
| T-062 | Public site and legal pages | T-071, approved design, lawyer |
| T-055 | Home screen and simple navigation, unbuilt features hidden | approved design |
| T-087, T-066 | Health store, event processing | T-080 |
| T-072, T-073, T-074 | Admin: feature settings, templates and payments, clinics | T-094 |
| T-057, T-060 | Medicine list upload, operations screen | T-070 |
| T-054 | Signed database access context | T-082 |
| T-085 | Patient erasure | lawyer's retention answer |
| T-088 | Prescription records: override reasons, PIN race | T-080 |
| T-089, T-090 | Alerts, support instructions for AI agents | T-087 |
| T-095 | Google AI for one or two consenting clinics (D-033) | T-065, T-067, T-070, T-093 |

## Step 3: polish and launch
T-091 shared error codes on every screen (runs alone), T-075 new look, T-076 consultation cleanup, T-092 support desk, T-098 smooth under heavy use (screens and server), T-077 launch rehearsal, T-078 release v2.0.0. The owner then deploys production (D-020).

## After launch
T-050 pharmacy (owner: can wait), T-049 paper scan, T-052 analytics and branches, T-053 WhatsApp API, T-056 feature switches, T-079 message wording.
