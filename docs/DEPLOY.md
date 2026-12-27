# Putting a version live

Only the owner puts anything live (AGENTS B §3b). Soma runs on one server in Mumbai, `soma-db`: the API and both databases ([HOSTING.md](HOSTING.md)). Cloudflare Pages serves the three sites. GitHub has no way into the server, so a release has two parts: the server from your computer, then the sites from GitHub.

## Every release

HQ tells you the tag, for example `v1.2.0`. On your computer, in your clone of the repository:

```bash
git fetch --tags && git checkout v1.2.0
nvm install                    # the Node this version needs (.nvmrc)
corepack enable && pnpm install --frozen-lockfile
infra/server/start.sh          # only when the release note says that infra/server changed
infra/server/migrate.sh        # 1. tables. Ends with "applied: …" for each database
infra/server/deploy-api.sh     # 2. the API. Ends with "ok: … is running"
```

3. GitHub → **Actions → Deploy production → Run workflow**, on `main`, with the tag.

The order matters. The server refuses an API whose table changes are missing. The workflow stops before it changes anything if the server does not run this very version, with real data, for these addresses. It ends by checking every site at its real address, down to the databases. Between 2 and 3 the old sites use the new API, so do 3 straight away, outside clinic hours.

## What an update does to pages that are open

Update when the clinic is closed, or tell it first.

- **The server restarting** takes a few seconds, up to 15 if a request is still open. A save made just then says "Not saved. Your entry is still here." Trying again works. Live updates come back by themselves. A recording that is running ends and can't be used.
- **An open page keeps the old version** until it is loaded again. Nothing tells the person.
- **After the sites are updated**, moving to a part of an old page that was not opened yet may say "This page could not be shown", with **Load again**. Loading again brings the new version. A consultation's prescription saves itself; anything else typed and not saved is lost by loading again.
- So after an update, ask everyone to load their page again before the day starts.

## Back to the version before

```bash
infra/server/deploy-api.sh --rollback                                        # the API, about a minute
gh workflow run deploy-production.yml --ref main -f tag=v1.1.0               # the sites, or by hand as in step 3
```

**What can't be undone:** table changes stay. An older version normally works with newer tables, and HQ's release note says when it does not. Getting older data back means restoring a backup ([BACKUPS.md](BACKUPS.md)), and everything saved since that backup is lost.

## The very first release: from made-up to real data

Once only, and only when the first clinic's agreement is signed and the patient consent is in use: `start-real.sh` makes the owner type exactly that.

1. **Test site off the server.** GitHub → Settings → Secrets and variables → Actions → Variables: delete `PREVIEW_API_ORIGIN`. Run **Deploy preview** on `dev`. The test site then uses its own Worker and test database.
2. **Addresses.** In Cloudflare → Workers & Pages, open each project → Custom domains, and add: `clinic-os-web` → `app.soma.anatomlabs.in`, `clinic-os-admin` → `admin.soma.anatomlabs.in`, `clinic-os-public` → `soma.anatomlabs.in`. Wait until each says **Active**. If one does not within a day, use `app.anatomlabs.in` and `admin.anatomlabs.in` here and below.
3. **GitHub variables**, same page as in 1: `PROD_API_ORIGIN` = `https://api.anatomlabs.in`, `PROD_WEB_ORIGIN` = `https://app.soma.anatomlabs.in`, `PROD_ADMIN_ORIGIN` = `https://admin.soma.anatomlabs.in`, `PROD_PUBLIC_ORIGIN` = `https://soma.anatomlabs.in`.
4. **The server**: the commands under "Every release", with `infra/server/start.sh --with-api`. Then:

   ```bash
   infra/server/start-real.sh     # other addresses: --web https://… --admin https://… --public https://…
   infra/server/first-admin.sh    # your own admin login
   infra/server/proxy-key.sh      # the sites' new key, to paste as the GitHub secret PROD_API_PROXY_KEY
   ```

   `start-real.sh` shows what is on the server, backs it up, asks you to type a sentence, and then deletes all of it. It makes new keys, which nobody sees, and saves them locked in `~/soma-keys-….gpg`. **Copy that file to the two places where your private backup key is.** Without it a backup is of little use. If the script stops, run it again.
5. **The workflow**, as in step 3 of every release. Then sign in to the admin, set up the authenticator app, and invite a second Super Admin under Team.
6. **An alarm** that emails you when Soma is down: steps in [HOSTING.md](HOSTING.md#who-notices-when-it-is-down).
7. **The new system is empty.** In the admin: **Medicines** → upload the medicine list (without one, nothing can be prescribed). Then **Clinics** → add the clinic, its deal and its features. For split payments, refunds and bills, put **Billing and Invoices** in the clinic's deal: it replaces the Fee Tally that a clinic otherwise starts with, which has none of them.

The daily check (Actions → **Backup check**, job **The sites reach the API**) then asks through the three sites every morning and looks at the disk. It starts by itself once the `PROD_*_ORIGIN` variables exist.

## What GitHub holds

| Name | For |
|---|---|
| Secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Both sites. Token rights: Account → Cloudflare Pages: Edit, Workers Scripts: Edit, Account Settings: Read, Hyperdrive: Read |
| Secret `PROD_API_PROXY_KEY`, variables `PROD_API_ORIGIN`, `PROD_WEB_ORIGIN`, `PROD_ADMIN_ORIGIN`, `PROD_PUBLIC_ORIGIN` | The live sites |
| Everything else in [deploy-preview.yml](../.github/workflows/deploy-preview.yml) | The test site only. Made-up data only |

The live API's own keys and accounts (email, files, Google AI) are on the server only: `sudo soma-api-settings` there. The server takes no test sign-in code, no `mock` AI and no free Google key once its data is real.

## The test site

**Actions → Deploy preview → Run workflow** on `dev`. It uses its own Worker (`clinic-os-api-preview`) and the database in `PREVIEW_DATABASE_URL`. While `PREVIEW_API_ORIGIN` is set, it uses the API on our server instead: update that API from the same commit first (`migrate.sh`, then `deploy-api.sh`). It publishes nothing if that API is another version, or if it is the live server.
