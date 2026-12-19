# Backups (T-015, D-025, D-029)

## What runs
- `.github/workflows/db-backup.yml`, every 6 hours (00:17, 06:17, 12:17, 18:17 UTC): `pg_dump` of the **control plane** and the **shared patient DB** as `backup_reader`, encrypted to the owner's **public** GPG key, uploaded to `gs://$GCS_BUCKET/backups/control/` and `…/patient/` as `clinic-os-<db>-<UTC stamp>.dump.gpg` plus a `.sha256`. The bucket must be in asia-south1 (checked every run).
- Same workflow, monthly (1st, 09:13 IST): for each DB (a) the newest stored backup is ≤ 13 h old, its sha256 matches, and it is encrypted to the owner's key; (b) a live round trip with a throwaway key pair generated in CI: dump → encrypt → decrypt → restore into a scratch Postgres 16 → checks (migrations present, forced RLS on every table, row counts). CI never holds the owner's private key or a passphrase.
- `.github/workflows/keepalive.yml`, daily: `SELECT 1` on both DBs and an Upstash `PING` (Supabase free projects pause when idle).
- Every job skips with a notice until its secrets exist. Schedules only run from `main`. GitHub emails the owner when a scheduled run fails.
- BYO patient databases (a clinic's own Postgres) are backed up by their owner (D-025).

## One-time setup (owner)
1. **GPG key pair** on your own computer (Mac user `adi`):
   ```bash
   brew install gnupg
   gpg --quick-gen-key "Clinic OS backups <you@example.com>" future-default default never
   gpg --armor --export "Clinic OS backups" > clinic-os-backup.pub.asc
   ```
   Put the contents of `clinic-os-backup.pub.asc` into the GitHub secret `BACKUP_GPG_PUBLIC_KEY`. Back up the **private** key offline (`gpg --armor --export-secret-keys "Clinic OS backups" > private.asc` onto an encrypted USB stick, then delete that file). Without it no backup can be restored.
2. **backup_reader role**: in each Supabase project (`cos-control`, `cos-patients`) run `infra/backup/create-backup-role.sql` as `postgres`, then `\password backup_reader` in psql. Save the URLs (`…?sslmode=require`) as GitHub secrets `BACKUP_CONTROL_DATABASE_URL` and `BACKUP_PATIENT_DATABASE_URL`. Never put them in Worker/app env (D-029).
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
