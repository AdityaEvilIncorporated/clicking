# Steps only the owner can do, 25 December 2026

Not a release yet: HQ adds the tag here when it exists. Commands: `docs/DEPLOY.md`, `.collab/reports/T-121.md`.

Before real data:
1. **Update the test server once.** Commands: `migrate.sh --seed`, `deploy-api.sh`, then **Deploy preview**, all on the same commit.
2. **30-minute load test on the real server**, with made-up data (commands in `.collab/reports/T-121.md`). It may fail on this small server; then we make the server one size bigger or reduce the work, before any clinic.
3. **Backup and restore check** on the server, right after step 1.
4. **Invite one real email address of yours**, to see the first real invitation arrive.
5. **Paid Google key** for the scribe. The steps come with T-095. Patients are told that Google's staff may listen to a flagged recording, kept up to 90 days.
6. **Hindi:** someone who reads Hindi well checks the consent words and the other Hindi lines.
7. **Your word that the clinic agreement and the patient consent are in use**, and whether recording may start without a lawyer's check.
8. **First clinic:** name, address, price, staff, start date; signed agreement; doctor's registration.

Going live (docs/DEPLOY.md, "The very first release"):
9. Test site off the server, the three addresses in Cloudflare, four GitHub variables.
10. `start-real.sh`: deletes the made-up data and starts with real data. Copy the keys file to two places.
11. `first-admin.sh`, `proxy-key.sh`, then the workflow **Deploy production** with the tag.
12. **A second Super Admin**, invited straight after the first sign-in.
13. Load the medicine list, set up the clinic, set up the alarm that emails when Soma is down.

Later:
- **Medicine list:** a registered pharmacist signs the sheet. Until then doctors see "Not checked" notes, and the agreement says so.
