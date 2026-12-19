# Plan v2: account changes (owner steps)

**Not needed any more:** Supabase. Skip it, or delete it if you already made one.

**(Superseded by D-018: no Oracle Cloud, no R2. See 20261220-0215-HQ-no-card-accounts.md.)**

**Old: Oracle Cloud (free server for the database)**
1. Sign up at oracle.com/cloud/free. Choose home region **India West (Mumbai)** or **India South (Hyderabad)**. You can't change it later.
2. **Upgrade to Pay-As-You-Go** (needs a card). Always Free resources stay free, and the server won't be reclaimed when idle. Set a **₹100 budget alert**.
3. Create an Ampere A1 (ARM) Ubuntu VM, 2 OCPU / 12 GB. If it says "out of capacity", retry later or use Hyderabad.
4. Make an SSH key on your Mac, add the public key to the VM, and tell HQ when it is running. T-013's RUNBOOK covers the rest.

**Cloudflare:** also enable R2 (free tier) and Zero Trust (for Tunnel).

Unchanged: Google Cloud (new project, Vertex AI asia-south1), Meta WhatsApp verification, NRCeS registration.
Later and optional: Azure OpenAI centralindia and AWS Bedrock India as fallbacks after T-012.
