# Backups

## What exists

- **The server makes them.** `soma-backup` runs on `soma-db` at 00:17, 06:17, 12:17 and 18:17 UTC (`infra/server/backup.sh`). It dumps both databases as the read-only role `backup_reader`, locks each file with the owner's **public** GPG key and adds it to `gs://soma-518619-backups/backups/control/` and `…/patient/`. The unlocked data only passes through a pipe.
- **Three files each time:** `clinic-os-<database>-<UTC time>.dump.gpg`, the same with `.sha256` (a checksum) and with `.rows` (how many rows each table had at that moment, nothing else).
- **The server can only add files to the bucket.** It cannot read, change or delete a backup. The bucket deletes them after 30 days.
- **GitHub checks once a day** (`backup-check.yml`, 09:17 in India): the newest backup of each database is at most 13 hours old, undamaged, and locked with the owner's key only. When that fails, GitHub emails the owner. GitHub has no key to the bucket or to the backups. Until the owner has set this up, the run only says that it is off.
- **On the server**, `sudo soma-check` says when each database was last backed up, and that the newest patient backup holds no recordings.
- **Every pull request** runs a whole round trip in CI with a throwaway key: dump, lock, unlock, restore, compare every row count.
- **Recordings are never backed up.** The rows of `storage_transient` are left out, and the backup stops before uploading if one is in it.

**Not in these backups:** files in the bucket `soma-518619-files` (when the API stores prescriptions and signatures there), a clinic's own database, and the settings on the server. Files stored in the database are included, and are locked a second time with `CLINIC_DB_ENCRYPTION_KEY`.

## Keep these safe, away from the server

| What | Without it |
|---|---|
| The private GPG key and its passphrase | **No backup can ever be opened** |
| `CLINIC_DB_ENCRYPTION_KEY` | Stored prescriptions, signatures and saved service passwords cannot be opened |
| `BETTER_AUTH_SECRET` | Everyone signs in again, and Super Admins must set up their authenticator again |
| The server's other settings (`sudo soma-api-settings` lists the names) | They must be made again at each service |

## The server is gone, what now

You lose at most the work of the **last 6 hours** (since the newest backup). Ask HQ to stay with you.

You need: your computer with this repository, the Google Cloud program, `gpg` with the private key, and the values in the table above.

1. **Don't delete anything**, neither the old server nor a bucket. If the old server still runs, stop it, so that nobody writes into it: `gcloud compute instances stop soma-db --project soma-518619 --zone asia-south1-a`
2. **Make a new, empty server** as described in [HOSTING.md](HOSTING.md#server), named `soma-db-2`, and tell the scripts about it. Keep this window open for all steps:

   ```bash
   cd ~/Projects/clicking
   export SOMA_VM=soma-db-2
   gpg --import /path/to/soma-backup-PRIVATE.asc     # only if the key is not on this computer
   ```

3. **Set it up.** It asks for the tunnel token. Cloudflare shows it under the tunnel `soma-db`:

   ```bash
   infra/server/start.sh --with-api --backup-key ~/soma-backup-public.asc
   ```

4. **Download the newest backup:**

   ```bash
   mkdir -p ~/soma-restore
   CONTROL=$(infra/backup/fetch-newest.sh control ~/soma-restore)
   PATIENT=$(infra/backup/fetch-newest.sh patient ~/soma-restore)
   ```

5. **Put it on the new server.** The file `soma-keys-….gpg` holds the two keys that nobody ever saw. `gpg` asks for your passphrase:

   ```bash
   KEYS=$(ls ~/soma-keys-*.gpg | tail -1)       # or its place on your other device
   infra/server/restore.sh --keys "$KEYS" "$CONTROL" "$PATIENT"
   ```

   It should say `ok: the same number of rows as in the backup` twice and `ok: the key belongs to this backup`. If it stops, nothing on the server has changed: fix the reason and run it again. At the end, two `FAIL` lines about settings are normal: step 6 is still to do.
6. **Enter the settings and start the API.** The first part takes the two **old** keys from the same file and makes a new key for the sites. Nothing is shown:

   ```bash
   server() { gcloud compute ssh soma-db-2 --project soma-518619 --zone asia-south1-a --tunnel-through-iap --command="$1"; }
   for name in CLINIC_DB_ENCRYPTION_KEY BETTER_AUTH_SECRET; do
     gpg --quiet --decrypt "$KEYS" | sed -n "s/^$name=//p" | server "sudo soma-api-settings $name"
   done
   openssl rand -hex 32 | server 'sudo soma-api-settings API_PROXY_KEY'
   for pair in APP_ENV=production AI_MODE=vertex_mumbai BETTER_AUTH_URL=https://app.soma.anatomlabs.in \
     WEB_ORIGIN=https://app.soma.anatomlabs.in,https://admin.soma.anatomlabs.in \
     PUBLIC_ORIGIN=https://soma.anatomlabs.in BREVO_FROM_EMAIL=noreply@anatomlabs.in; do
     printf %s "${pair#*=}" | server "sudo soma-api-settings ${pair%%=*}"
   done
   ```

   Then the email key, which you make again at Brevo and paste, and the API. Check out the tag that was live, not a newer one:

   ```bash
   gcloud compute ssh soma-db-2 --project soma-518619 --zone asia-south1-a --tunnel-through-iap -- -t sudo soma-api-settings BREVO_API_KEY
   git checkout v1.2.0 && pnpm install --frozen-lockfile
   infra/server/deploy-api.sh
   ```

   If it says that table changes are missing, run `infra/server/migrate.sh` first and then again. Add the Google settings the same way if they were in use.
7. **Give the sites the new key.** Until then every page of Soma fails, although `/api/health` already says `ok`. If this is forgotten, the next daily check fails and names the site:

   ```bash
   infra/server/proxy-key.sh      # paste it as the GitHub secret PROD_API_PROXY_KEY
   ```

   Then GitHub → **Actions → Deploy production → Run workflow**, with the tag that was live.
8. **Check.** `sudo soma-check` on the server shows no `FAIL`. Sign in, open today's queue and one stored prescription. Tell the clinic the time of the backup: they enter again what they did after it ([PILOT.md](PILOT.md#4-when-something-stops-working-for-the-clinic)).
9. Start the first backup of the new server: `sudo systemctl start soma-backup`. Keep `export SOMA_VM=soma-db-2` for every later command, and tell HQ, so that the scripts get the new name.
10. Delete `~/soma-restore`.

Both servers use the same tunnel. That is why the old one must be stopped.

## Look at a backup, or practise

On your own computer, with Docker Desktop and `gpg`:

```bash
mkdir -p ~/soma-restore
infra/backup/owner-restore.sh "$(infra/backup/fetch-newest.sh patient ~/soma-restore)"
```

It should say `row counts match the source for all … tables` and `restore check ok`. The data is then in the container `clinic-os-restore`, on your computer only. While it works, an unlocked copy lies in a temporary folder that it deletes at the end. Remove the container when finished: `docker rm -f clinic-os-restore`. Do this once a month, and after every change to the backup key.

## When GitHub's email says "Backup check" failed

1. Open the run and read the red line.
2. `the newest backup is … hours old`: sign in to the server and run `sudo journalctl -u soma-backup -n 30 --no-pager`, then `sudo systemctl start soma-backup` and `sudo soma-check`.
3. `not locked with the owner's key` or `damaged`: tell HQ at once, and change nothing on the server.
4. `could not be started`, or an error from Google's sign-in: the check is broken, not the backup. `sudo soma-check` tells you about the backup.

## Files

`infra/server/`: `backup.sh` (the job), `restore.sh` (your computer), `restore-db.sh` (its part on the server). `infra/backup/`: `fetch-newest.sh`, `check-newest.sh` (the daily check), `verify-backup.sh`, `owner-restore.sh`, `pg-restore-check.sh`, `count-rows.sh`, and for CI's round trip `ci-roundtrip.sh`, `pg-backup.sh`, `create-backup-role.sql`.
