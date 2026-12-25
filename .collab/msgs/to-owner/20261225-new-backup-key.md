# New backup key (about 15 minutes, Mac user adi)

For a forgotten backup passphrase. The old backups can't be opened any more. They hold made-up data only, so nothing is lost. **Once real patients are in Soma, a forgotten passphrase means that no backup can ever be opened.**

**1. Choose a new passphrase and write it down first,** in your password manager or on paper in a safe place. Never send it to Claude.

**2. Make the new key and test it.** gpg asks for the passphrase two or three times. The last time is the test, so type it yourself from your note.

```bash
gpg --quick-gen-key "Soma server backups" default default never \
&& gpg --armor --export "Soma server backups" > ~/soma-backup-2-public.asc \
&& (umask 077; gpg --armor --export-secret-keys "Soma server backups" > ~/soma-backup-2-PRIVATE.asc) \
&& echo "the passphrase works" | gpg --quiet --trust-model always --encrypt --recipient "Soma server backups" --output ~/soma-key-test.gpg \
&& gpgconf --kill gpg-agent \
&& gpg --quiet --decrypt ~/soma-key-test.gpg && rm ~/soma-key-test.gpg
```

Go on only when you see `the passphrase works`.

**3. Give the server the new key and make a fresh backup.** Only the public half goes there.

```bash
cd ~/Projects/soma-server && infra/server/start.sh --backup-key ~/soma-backup-2-public.asc \
&& gcloud compute ssh soma-db --project soma-518619 --zone asia-south1-a --tunnel-through-iap --command='sudo systemctl start soma-backup && sudo soma-check'
```

You should see `0 failed` at the end.

**4. Check that the new backup can be restored.** Docker Desktop must be open.

```bash
cd ~/Projects/soma-server && mkdir -p ~/soma-restore \
&& infra/backup/owner-restore.sh "$(infra/backup/fetch-newest.sh control ~/soma-restore)" \
&& infra/backup/owner-restore.sh "$(infra/backup/fetch-newest.sh patient ~/soma-restore)" \
&& docker rm -f clinic-os-restore && rm -r ~/soma-restore && echo RESTORE OK
```

You should see `RESTORE OK`.

**5. Keep the key safe.** Copy `soma-backup-2-PRIVATE.asc` from your home folder to an encrypted USB stick that you keep in another place. Don't keep the passphrase with it. After that you can delete the old `soma-backup-PRIVATE.asc`.
