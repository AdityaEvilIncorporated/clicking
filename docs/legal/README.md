# Legal pack: status and open items

Nine drafts for Soma, written 23 December 2026. None is in force or published. They were checked against the code on `dev` at `6cad6f7`. They are drafts, not legal advice.

## The documents

| Document | Shown to | Indian lawyer before use? |
|---|---|---|
| [Privacy Policy](01-privacy-policy.md) | Everyone, on the site | Yes, before real patients |
| [Terms of Service](02-terms-of-service.md) | Clinics | Yes, before any paid contract |
| [Data Processing Agreement](03-data-processing-agreement.md) | Clinics | Yes, before real patients |
| [Patient recording and WhatsApp consent](04-patient-recording-consent.md) | Patients | Yes, before real patients, plus a native Hindi check |
| [Cancellation and Refund Policy](05-cancellation-and-refund-policy.md) | Clinics | Quick check with the Terms |
| [Cookie Notice](06-cookie-notice.md) | Everyone | Not essential |
| [Grievance Redressal](07-grievance-redressal.md) | Everyone | Quick check with the Privacy Policy |
| [Pilot Agreement](08-pilot-agreement.md) | Pilot clinics | Yes, before signing |
| [Sub-processors](09-subprocessors.md) | Clinics | Not essential |

## Fix before real patients

These are places where the product or hosting does not yet match what the drafts say.

| # | Gap found | Where | Fix |
|---|---|---|---|
| 1 | Consent boxes start ticked at reception and on QR check-in. The DPDP Act asks for a clear affirmative action. | `docks/reception-queue/ui/QuickCheckInCard.tsx:55`, `apps/public/src/checkin/QrCheckInPage.tsx:47` | Start both empty |
| 2 | The recording API does not check consent. Only the consult screen hides the button. | `docks/ambient-scribe/api/index.ts` | Refuse audio on the server without current consent |
| 3 | Quick Dictate works without consent. It could record a patient in the room, and it sends audio to the same AI service. | `docks/quick-dictate/api/index.ts` | Refuse audio on the server without current consent |
| 4 | No withdrawal button was found. Staff can only change the choice at the next check-in. | Patient profile | Add one-tap withdrawal |
| 5 | The consent text shown is one line. It lacks the purpose, rights and complaint details, and has no guardian field. | `docks/reception-queue/ui/types.ts:84`, `apps/public/src/checkin/format.ts` | Use document 04 and save its version |
| 6 | Erasing a patient clears the profile only. Visits, prescriptions, PDFs and shared links stay. | `apps/api/src/patient-routes.ts:415` | Erase or lock the rest, and end shared links |
| 7 | Patient export covers profile, consents, visits and approved prescriptions. It leaves out bills, vitals, appointments and reminders. No whole-clinic export or account deletion was found. | `apps/api/src/patient-routes.ts:343` | Add both |
| 8 | Follow-ups can be sent by manual WhatsApp link without consent. | `docks/followup-reminders/api/index.ts:591` | Block, or record a reason |
| 9 | QR check-in shows first name, age and sex to anyone who enters a patient's phone number. | `packages/db/migrations/patient/0013_public_qr_checkin.sql` | Verify the phone first |
| 10 | The default prescription PIN is the last 4 digits of the patient's phone. | `apps/api/src/rx-share-routes.ts:247` | Use a random PIN, or birth year |

## Hosting promises to correct

- **"100% India data residency" on the landing page and "hosted exclusively in Mumbai" on the desk card are too strong.** Cloudflare handles traffic on a global network. [Its live-update storage has no India option](https://developers.cloudflare.com/durable-objects/reference/data-location/). The drafts say the databases are in Mumbai and traffic may pass outside India.
- **AI may process recordings outside India.** The owner approved this on 24 December 2026 for one or two consenting clinics. Google says [regional processing outside the US and EU needs reserved capacity](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/data-residency), which is over budget. Storage and backups stay in India. The "100% India" wording on the site, and "hosted exclusively in Mumbai" on the desk card, must not be used for these clinics.
- **The code does not support this exception yet.** It needs a per-clinic switch that is off by default, and a server check that the patient's stored consent mentions processing outside India. The India-only product rule and D-027 also need updating. Keep real recordings off until then.
- **The planned AI model must change.** The code still names `gemini-2.5-flash`, which is reported retired.
- **"Zero data retention" is not automatic.** Google [caches inputs for up to 24 hours by default and may log prompts to detect abuse](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/data-governance). Turn caching off and settle the logging question first. Until then, "deleted within 5 minutes" is true only of our own servers.
- **Audio can outlast 5 minutes in failure cases.** The clean-up job handles 15 sessions a minute, and the browser's encrypted copy waits until the app is next opened. The privacy draft discloses the browser case.
- **Retention periods are not automated.** No job was found that deletes old accounts, logs or expired links.
- **Backups must be in India before real patients.** The current GitHub option is for made-up data only.

## The law used

| Law | What matters | Date |
|---|---|---|
| [DPDP Rules, 2025](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf) | Notice, security, breach notice (Board report in 72 hours), one-year logs, grievance reply within 90 days | Main duties start 18 months after publication, so about 13 May 2027. A [shorter period was reported](https://dpdprules.org/blog/dpdp-18-months-to-12-months-proposal) but no notification was found |
| [DPDP Act, 2023](https://www.indiacode.nic.in/bitstream/123456789/22037/2/a2023-22.pdf) | Free, specific consent; easy withdrawal; processor contract; parental consent; penalties up to ₹250 crore | Same |
| [IT Rules on sensitive data, 2011](https://PRSINDIA.org/files/bills_acts/bills_parliament/2011/IT_Rules_2011.pdf) | Health data needs written consent, a privacy policy, and a grievance officer who answers within one month | In force now, [until 13 May 2027](https://www.taxmann.com/post/blog/spdi-rules-vs-dpdp-act) |
| Sending health data abroad | No ban on sending health data abroad was found. Today, [2011 Rule 7](https://PRSINDIA.org/files/bills_acts/bills_parliament/2011/IT_Rules_2011.pdf) needs equal protection at the receiving end, plus consent or a contract that needs the transfer. From May 2027 the government may [restrict countries or set conditions](https://www.taxmann.com/post/blog/data-localisation-cross-border-transfer-dpdp) | No restricted country was notified as of October 2026 |
| [CERT-In directions, 2022](https://nishithdesai.com/research-and-articles/hotline/technology-law-analysis/cyber-security-india-revamps-rules-on-mandatory-incident-reporting-allied-compliances-5507) | Report listed incidents within 6 hours; keep logs in India for 180 days | In force |
| [Medical ethics regulations, 2002](https://ijme.in/articles/the-indian-medical-council-professional-conduct-etiquette-and-ethics-regulations-2002/?galley=html) | Confidentiality; 3-year records for admitted patients; records given within 72 hours; registration number on prescriptions | In force. No OPD period is stated in the clause, so ask the lawyer |
| [Telemedicine guidelines](https://covid19dashboard.mohfw.gov.in/pdf/Telemedicine.pdf) | AI may not prescribe or counsel; the doctor must | In force |
| [CDSCO software guidance, 2026](https://www.lexorbis.com/cdsco-issues-guidance-on-medical-device-software-under-the-medical-devices-rules-2017/) | Record-keeping and billing software is generally outside device rules, but clinical decision support can bring it in | Listed July 2026 |

The CDSCO and CERT-In rows rest on law-firm summaries, because the official pages could not be opened. The others were read through automated summaries of the linked pages, not word for word. The lawyer should confirm the wording.

**Biggest legal question:** our allergy, duplicate-medicine and maximum-dose alerts may count as clinical decision support. The drafts therefore do not claim that Soma is "not a medical device". Ask the lawyer or CDSCO before paid launch.

## Facts needed from the owner

- [ ] Registered name and entity type (proprietorship, LLP or company), address, and company number if any
- [ ] GSTIN, if registered
- [ ] Grievance officer: name, email, phone
- [ ] Emails for support, privacy, billing, legal and security, plus phone and support hours
- [ ] Final domain, and proof that you own it
- [ ] An order for each clinic: features, doctors, limits, price and billing period. The landing page still shows fixed plans and needs to change
- [ ] Refund window (14 days proposed) and late-payment grace (15 days proposed)
- [ ] Data export window and backup expiry (30 days each proposed)
- [ ] City for court jurisdiction
- [ ] Pilot dates, fee and liability amount
- [ ] Effective date and consent notice version

## Questions for the lawyer

1. Do the safety alerts make this a medical device?
2. Is a tick recorded by reception enough proof of consent, including for relatives in the room?
3. How long must OPD records be kept in the launch state, and how does that limit erasure?
4. Is the liability cap valid, and should data breaches have a higher one?
5. Which children's consent exemption applies to a clinic and to us?
6. Does our consent wording meet Rule 7 of the 2011 Rules for sending voice recordings to Google outside India?
7. Do Google Cloud's standard terms give "the same level of data protection", or do we need more?
8. Does any state clinic law, medical council rule or ABDM policy restrict processing patient data abroad? The [ABDM policy we read](https://ia601700.us.archive.org/28/items/health_management_policy/health_management_policy.pdf) has no clear rule, and it may not be the latest version.
9. Does a relative who speaks in the room need to give separate consent for processing abroad?
10. Should a parent or guardian be able to agree to this for a child, or should children be left out of the pilot?
