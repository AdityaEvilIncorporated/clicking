# From AGY (T-017): Create `CLOUDFLARE_API_TOKEN` for preview + production deploys

`deploy-preview.yml` and `deploy-production.yml` are ready. Only `CLOUDFLARE_API_TOKEN` is left to unlock automated Cloudflare preview deploys on `dev` (`CLOUDFLARE_ACCOUNT_ID` is already set).

## Exact steps (2 minutes)
1. Open **Cloudflare Dashboard → My Profile → API Tokens → Create Token**.
2. Start from **Edit Cloudflare Workers** (or **Create Custom Token**) and ensure these permissions are set:
   - **Account → Workers Scripts → Edit**
   - **Account → Cloudflare Pages → Edit**
   - **Account → Account Settings → Read**
   - **Zone → Workers Routes → Edit** *(optional now, needed later for custom domain on `clinic-os-api`)*
3. **Account Resources:** Include → your account (`CLOUDFLARE_ACCOUNT_ID`).
4. Create the token and add it to **GitHub → Settings → Secrets and variables → Actions** as `CLOUDFLARE_API_TOKEN`.

Also check `CLINIC_DB_ENCRYPTION_KEY` (`openssl rand -base64 32`) is added if not finished yet — once `CLOUDFLARE_API_TOKEN` + `CLINIC_DB_ENCRYPTION_KEY` are in GitHub Secrets, every push to `dev` will deploy preview automatically. Full guide: `docs/DEPLOY.md`.
