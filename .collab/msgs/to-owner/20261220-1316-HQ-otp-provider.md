# Heads-up: preview/production have no way to sign in yet
from: HQ · 2026-12-20 13:16 IST

Auth (T-009) is merged. It sends sign-in codes by email only, and no mail service is chosen yet, so a preview or production deploy would show the login page and then fail to send a code. That is deliberate: it is safer than a fake code path.

What happens next:
1. HQ shortlists mail/OTP providers that need **no credit card** and can send from India (as part of T-028). You get 2–3 options with their limits.
2. You pick one, sign up, and add its key as a GitHub secret yourself (HQ never handles keys).
3. Nothing is needed from you right now. If you already have a mail service you'd like to use, reply with its name.

Also still pending from earlier: `CLOUDFLARE_API_TOKEN`. AGY's T-017 will give you the exact token permissions.
