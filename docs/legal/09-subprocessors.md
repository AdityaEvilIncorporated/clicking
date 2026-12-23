# Sub-processors

**DRAFT, not in force.** This is the intended live setup. Update it to match what is switched on before publishing.

| Provider | What it does | Patient data | Location |
|---|---|---|---|
| Supabase | Databases, and files when no separate storage is set | Yes | Mumbai |
| Google Cloud | AI drafting, file storage, backups | Yes, once set up | Mumbai for storage. [CONFIRM AI PROCESSING LOCATION] |
| Cloudflare | Website, app traffic, live screen updates | Passes through | Global network, not limited to India |
| Upstash (if used) | Rate limits, live updates | Identifiers only | Mumbai |
| Brevo or Zoho ZeptoMail | Sign-in emails to doctors and staff | No | [CONFIRM. ZeptoMail uses its India service] |
| Microsoft Azure and Amazon Web Services (backup AI, not in use) | AI drafting if the main AI fails | Yes, if switched on | Indian regions |
| Meta (WhatsApp) | Messages the clinic sends | Phone number and a private link | Global. Governed by WhatsApp's terms |

GitHub holds our code and may hold test backups with made-up data only. It must never hold real patient backups.
