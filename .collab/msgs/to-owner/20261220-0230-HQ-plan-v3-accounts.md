# Plan v3: accounts (no credit card). Owner steps

Skip **Oracle Cloud** and **Cloudflare R2**. They're no longer needed.

1. **Google Cloud India (UPI):** console.cloud.google.com → Billing → create a billing account with **Country India, Currency INR, Payment type Manual payments (prepay)** → pay ₹500–1,000 by UPI QR. Create the project, enable **Vertex AI** and **Cloud Storage**, and create a bucket in **asia-south1**. Tell HQ when that's done; HQ tells you which service-account key to make and where to paste it (GitHub secrets, never chat).
2. **Aiven:** sign up (free plan). **Only pick an India region.** If no India region is offered on the free plan, tell HQ, and you'll make a **Supabase Free** project in **Mumbai** instead (used only as a plain database).
3. **Upstash:** sign up and create a free Redis database in **Mumbai (ap-south-1)**.
4. **Cloudflare:** sign up (free). Pages + Workers need no card.
5. Unchanged: Meta WhatsApp verification, NRCeS registration.

You never paste keys in chat. HQ gives you exact "GitHub → Settings → Secrets → New secret" names.
