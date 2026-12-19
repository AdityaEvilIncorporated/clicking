# No-credit-card stack (D-018): owner steps

**Not needed any more:** Oracle Cloud, Cloudflare R2. Skip them.

1. **Google Cloud** (UPI prepaid, the same account as Vertex AI): one project, region `asia-south1`. Enable Vertex AI and Cloud Storage. Set a budget alert. Tell HQ when it exists; HQ then gives you the exact bucket and key steps (no keys in chat).
2. **Aiven**: sign up (no card), create a Free PostgreSQL service, and tell HQ which cloud/region it shows. If it isn't in India, we use Supabase Free Mumbai for the pilot database instead (D-019).
3. **Upstash**: sign up (no card), create a Redis database in an India region (Mumbai) if offered, and tell HQ the region.
4. **Cloudflare**: sign up (free, no card). Pages and Workers only.

Unchanged: Meta WhatsApp verification, NRCeS registration.
Never paste passwords or keys into chat: they go into GitHub secrets or Cloudflare secrets, entered by you.
