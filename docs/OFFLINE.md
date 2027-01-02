# Working without internet

The rules and the design for offline use. The tasks are T-170 to T-173, built in that order. The owner chose all four on 26 December 2026, with approving and printing included. Nothing of this is built yet; each task updates this page to say what is.

**Offline** means a drop of minutes, up to one working day, on a clinic computer that is already signed in. It is not a way to run a clinic with no internet at all.

## What works offline

| Job | Offline | Task |
| --- | --- | --- |
| Open or refresh Soma, read today's queue and patients | Yes, as last seen | T-170 |
| Add a patient, give a queue number, vitals, the visit's fee | Yes, on one front desk computer | T-171 |
| Write a prescription | Yes, for patients already on that computer | T-172 |
| Approve and print it | Yes, with the clinic's own medicine list | T-173 |
| Older patients and records, voice, WhatsApp, lab, reports, day close, refunds, new bills in Billing, admin, settings | No | |

Two computers cannot see each other offline. A patient added at the front desk during the drop reaches the doctor's computer when the internet is back. Until then the doctor uses paper for that patient. Only where one person does both jobs on one computer does the whole visit work offline.

## Rules that no task may bend

1. **Off until switched on.** A computer keeps nothing about patients until an owner has approved it as an offline computer. Every other browser behaves as it does today.
2. **Encrypted and small.** Only today's patients, the clinic's medicine list, what printing needs, and unsent work. AES-GCM with a non-extractable key per clinic and user, as in `docks/ambient-scribe/ui/capture/buffer.ts`. No patient data in `localStorage`, `sessionStorage`, the service worker's cache, URLs or logs.
3. **Nothing is lost or doubled in silence.** Each kept action has an id made on the computer before it is stored. The database makes a repeat harmless. What the server refuses stays on the computer in "Needs attention", with a reason in plain words, until a person settles it.
4. **The server decides.** Every kept action goes through the same session, role, clinic, feature and safety checks as an online one. "It was made offline" never skips a check.
5. **An empty dose blocks approval** offline too, unless a Super Admin switched that check off for the clinic (D-067). The safety checks are `packages/safety`, the same code. Never a second copy, never AI.
6. **Recording needs internet.** The five-minute deletion of audio does not change. Nothing here touches `docks/ambient-scribe` or `docks/quick-dictate`.
7. **The words are true.** `OfflineMessage keepsChanges` only on a screen that keeps the change and sends it, with a test (`docs/DESIGN.md`).
8. **Made-up patients only** in every test. Offline is switched on for no real clinic until the privacy policy and the clinic agreement say that patient data is kept on clinic computers, and the owner says so in their own words.

## The parts

- **`packages/offline`** (new, no dock imports): the connection state, the encrypted store, the list of kept actions and the sender. Docks use it; it knows nothing about them. Each dock registers how to send its own kinds of action.
- **Service worker** in `apps/web`: keeps the app's files only. It must not handle `/api/*` at all, so live updates and sign-in stay as they are.
- **Today's pack**: one authenticated answer from the API with what the signed-in role may already see today. Kept encrypted, replaced whole.

### Is there internet?

`navigator.onLine` is true on Wi-Fi without internet, so it is only a hint. The one shared state turns to offline when a call to our own `/api` fails to leave, times out, or gets 502, 503 without a body, 504 or 52x; or when the browser says offline. It turns back only when `/api/health` answers. While offline it asks after 5, 10, 20, 40 and then every 60 seconds, and at once on the browser's `online` event.

### What is kept, and for how long

| Kept | Deleted |
| --- | --- |
| App files | when a new version takes over |
| Today's pack | replaced at each refresh; at sign-out; at the first use on a new India day; at once when the server says the computer is no longer approved |
| Unsent actions | when the server confirms each one, or a person settles it |

After 24 hours without the server, the pack is locked until the person signs in again. Unsent actions are never deleted by a timer. Sign-out with unsent actions asks first and says how many; signing out anyway keeps them, encrypted, for the same person.

Ask for `navigator.storage.persist()` when a computer is approved, and say so if it is refused. Safari can delete saved data after seven days of use without a visit, so the setup page recommends Chrome or Edge.

### Sending

Runs in the page, not in Background Sync, which some browsers lack. One tab sends at a time (`navigator.locks`). Actions of one visit go in the order they were made; a refused one holds back only its own visit. Network failure: try again later, change nothing. 401: stop and ask the same person to sign in. Other 4xx: "Needs attention". Each action carries a format number, so a newer app can still send what an older one kept.

`made_at` is the computer's time. The server accepts it if it is not more than 5 minutes ahead and not more than 7 days old, and stores its own time beside it. Outside that: "Needs attention".

## How the tasks fit

T-170 → T-171 → T-172 → T-173. T-173 also needs T-146 (the clinic's own medicine list). Each is its own pull request and is safe to release alone. Database, payment, access and safety changes wait for Claude's review before the merge, as the handover of 25 December says.
