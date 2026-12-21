# Backups (T-015, T-029, D-025, D-030, D-031)

## What runs
- `.github/workflows/db-backup.yml`, every 6 hours (00:17, 06:17, 12:17, 18:17 UTC): `pg_dump` of the **control plane** and the **shared patient DB** as `backup_reader`, encrypted to the owner's **public** GPG key, uploaded to `gs://$GCS_BUCKET/backups/control/` and `…/patient/` as `clinic-os-<db>-<UTC stamp>.dump.gpg` plus a `.sha256`. The bucket must be in asia-south1 (checked every run).
- Same workflow, monthly (1st, 09:13 IST): for each DB (a) the newest stored backup is ≤ 13 h old, its sha256 matches, and it is encrypted to the owner's key; (b) a live round trip with a throwaway key pair generated in CI: dump → encrypt → decrypt → restore into a scratch Postgres 16 → checks (migrations present, forced RLS on every table, row counts). CI never holds the owner's private key or a passphrase.
- `.github/workflows/keepalive.yml`, daily: `SELECT 1` on both DBs and an Upstash `PING` (Supabase free projects pause when idle).
- Every job skips with a notice until its secrets exist. Schedules only run from `main`. GitHub emails the owner when a scheduled run fails.
- BYO patient databases (a clinic's own Postgres) are backed up by their owner (D-025).
- **Raw audio is never backed up** (T-029). `pg-backup.sh` leaves out the rows of `public.storage_transient` (consultation audio, deleted within 5 minutes), keeping its schema; the list is `BACKUP_EXCLUDE_TABLE_DATA` in `infra/backup/lib.sh`. `count-rows.sh` reports such tables as `excluded`, and `pg-restore-check.sh` fails if one restores with any rows. Durable files in `storage_objects` (Rx PDFs, signatures) are in the backup, still AES-256-GCM-encrypted under `CLINIC_DB_ENCRYPTION_KEY` inside the GPG layer: **keep that key with your private GPG key**, or restored files can't be read.

## No-Google target: private GitHub artifact (synthetic data only, D-031)
While Google Cloud isn't set up, backups can go to GitHub instead of GCS:
- Set the **repository variable** (not a secret) `BACKUP_TARGET=github-artifact`: Settings → Secrets and variables → Actions → Variables. Still needed as secrets: `BACKUP_GPG_PUBLIC_KEY`, `BACKUP_CONTROL_DATABASE_URL`, `BACKUP_PATIENT_DATABASE_URL`.
- Each run uploads the same GPG-encrypted dump + `.sha256` as the workflow artifact `db-backup-control` / `db-backup-patient`, kept **14 days**. Artifacts of a private repo are visible only to people with access to it.
- Every run prints a notice that this target is for **synthetic data only**. It is refused when the repository is public or the repository variable `DATA_MODE` is `real`. GitHub storage is not in India: before real patient data, set up GCS asia-south1 (or another India target) and delete the variable.
- If `GCP_SA_KEY_JSON` and `GCS_BUCKET` are set, GCS is used and the variable is ignored.
- The monthly restore test reads the newest unexpired artifact the same way as a GCS backup: age ≤ 13 h, sha256, recipient = your key, plus the live round trip.
- Restore on your Mac: download the artifact from the run page (Actions → DB backup → a run → Artifacts) or with `gh run download <run-id> -n db-backup-patient -D ~/Downloads/`, unzip, then run `owner-restore.sh` as below.

## One-time setup (owner)
1. **GPG key pair** on your own computer (Mac user `adi`):
   ```bash
   brew install gnupg
   gpg --quick-gen-key "Clinic OS backups <you@example.com>" future-default default never
   gpg --armor --export "Clinic OS backups" > clinic-os-backup.pub.asc
   ```
   Put the contents of `clinic-os-backup.pub.asc` into the GitHub secret `BACKUP_GPG_PUBLIC_KEY`. Back up the **private** key offline (`gpg --armor --export-secret-keys "Clinic OS backups" > private.asc` onto an encrypted USB stick, then delete that file). Without it no backup can be restored.
2. **backup_reader role**: in each Supabase project (`cos-control`, `cos-patients`) run `infra/backup/create-backup-role.sql` as `postgres`, then `\password backup_reader` in psql. Save the URLs (`…?sslmode=require`) as GitHub secrets `BACKUP_CONTROL_DATABASE_URL` and `BACKUP_PATIENT_DATABASE_URL`. Never put them in Worker/app env (D-030).
3. GitHub secrets `GCP_SA_KEY_JSON` and `GCS_BUCKET` (asia-south1). Add a lifecycle rule on `backups/` (e.g. delete after 30 days).
4. Run the workflow once by hand: Actions → DB backup → Run workflow (`backup`), then `restore-test`.

## Restore on your Mac (owner only)
Needs Docker Desktop and gpg with your private key imported.
```bash
cd ~/Projects/clicking
gcloud storage cp "gs://<GCS_BUCKET>/backups/patient/clinic-os-patient-<stamp>.dump.gpg*" ~/Downloads/
infra/backup/owner-restore.sh ~/Downloads/clinic-os-patient-<stamp>.dump.gpg
```
gpg asks for your passphrase. The script checks the sha256, decrypts, starts a local container `clinic-os-restore` (127.0.0.1:5434), restores into database `clinic_os_restored` and runs the same checks as CI. Open it with `docker exec -it clinic-os-restore psql -U postgres -d clinic_os_restored`. It holds real data once real backups exist: remove it when done with `docker rm -f clinic-os-restore`.

Restoring into a new production database is a separate, deliberate step: create the roles first (the migrations' `CREATE ROLE` list), then `pg_restore --exit-on-error --single-transaction` with owners kept. Ask HQ for a runbook before doing it for real.

## Files
`infra/backup/`: `pg-backup.sh`, `verify-backup.sh`, `pg-restore-check.sh`, `count-rows.sh`, `ci-roundtrip.sh`, `owner-restore.sh`, `create-backup-role.sql`, `lib.sh`.
