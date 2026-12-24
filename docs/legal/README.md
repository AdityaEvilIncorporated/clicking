# Legal pack: status and open items

Ten drafts for Soma by AnAtom, last updated 24 December 2026. None is in force or published. The gap list was checked against `dev` at `b4d3619`. These are drafts, not legal advice.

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
| [Clinic Order Form](10-clinic-order-form.md) | Each clinic, privately | Yes, with the Terms |

## Fix before real patients

These are places where the product or hosting does not yet match what the drafts say.

| # | Gap found | Where | Fix |
|---|---|---|---|
| 1 | Consent boxes still start ticked at reception. QR check-in is fixed. | `docks/reception-queue/ui/QuickCheckInCard.tsx:55` | Start both empty |
| 2 | No withdrawal button was found. Staff can only change the choice at the next check-in. | Patient profile | Add one-tap withdrawal |
| 3 | The consent text shown is one line. It lacks the purpose, rights and complaint details, and has no guardian field. | `docks/reception-queue/ui/types.ts:84`, `apps/public/src/checkin/format.ts` | Use document 04 and save its version |
| 4 | Erasing a patient clears the profile only. Visits, prescriptions, PDFs and shared links stay. | `apps/api/src/patient-routes.ts:415` | Erase or lock the rest, and end shared links |
| 5 | Patient export covers profile, consents, visits and approved prescriptions. It leaves out bills, vitals, appointments and reminders. No whole-clinic export or account deletion was found. | `apps/api/src/patient-routes.ts:343` | Add both |
| 6 | Follow-ups can be sent by manual WhatsApp link without consent. | `docks/followup-reminders/api/index.ts:591` | Block, or record a reason |
| 7 | The default prescription PIN is the last 4 digits of the patient's phone. | `apps/api/src/rx-share-routes.ts:247` | Use a random PIN, or birth year |
| 8 | Autopay is not built. No payment provider is chosen. | None yet | Follow section 13 of the Terms and the autopay rules below |
| 9 | Unconfirmed QR check-ins keep a name and phone number with no end date. | `dk_qr_checkin_submissions` | Delete them after a set time |

## Hosting promises to correct

- **"100% India data residency" on the landing page and "hosted exclusively in Mumbai" on the desk card are too strong.** Cloudflare handles traffic on a global network. [Its live-update storage has no India option](https://developers.cloudflare.com/durable-objects/reference/data-location/). The drafts say the databases are in Mumbai and traffic may pass outside India.
- **AI may process recordings outside India.** The owner approved this on 24 December 2026 for one or two consenting clinics. Google says [regional processing outside the US and EU needs reserved capacity](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/data-residency), which is over budget. Storage and backups stay in India. The "100% India" wording on the site, and "hosted exclusively in Mumbai" on the desk card, must not be used for these clinics.
- **The code does not support this exception yet.** D-033 records the decision and T-095 lists the work. The server now checks for recording consent (T-065), but not yet that the consent mentions processing outside India. Keep real recordings off until T-095 is done.
- **The planned AI model must change.** The code still names `gemini-2.5-flash`, which is reported retired.
- **"Zero data retention" is not automatic.** Google [caches inputs for up to 24 hours by default and may log prompts to detect abuse](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/data-governance). On the ordinary online terms, a flagged prompt, which here is the recording, [may be read by authorised Google staff and kept for up to 90 days](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/abuse-monitoring). Only a Google Cloud Master Agreement removes this by default. On 25 December 2026 (IST) the owner chose to go ahead and tell clinics and patients, and the drafts now do. The app's own notice still needs the same words (T-095). Turn caching off. "Deleted within 5 minutes" is true only of Soma's own copy, so never say that every copy is gone.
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
| [RBI e-mandate rules, April 2026](https://taxguru.in/rbi/rbi-issues-consolidated-directions-digital-payments-e-mandate-framework-2026.html) | Autopay needs the payer's approval to start, a notice at least 24 hours before each charge, and a way to stop it at any time. A charge above ₹15,000 needs approval each time. A mandate that varies can have a maximum | In force. Read through a summary |
| [Telemedicine guidelines](https://covid19dashboard.mohfw.gov.in/pdf/Telemedicine.pdf) | AI may not prescribe or counsel; the doctor must | In force |
| [CDSCO software guidance, 2026](https://www.lexorbis.com/cdsco-issues-guidance-on-medical-device-software-under-the-medical-devices-rules-2017/) | Record-keeping and billing software is generally outside device rules, but clinical decision support can bring it in | Listed July 2026 |

The CDSCO and CERT-In rows rest on law-firm summaries, because the official pages could not be opened. The others were read through automated summaries of the linked pages, not word for word. The lawyer should confirm the wording.

**Medicine checks not on yet:** on 25 December 2026 (IST) the owner chose to start the first clinic before a pharmacist signs the medicine sheet. Until then there is no check of allergy by group, highest daily dose, legal schedule, or one medicine under two salt names. Terms section 2 and Annex A of the Pilot Agreement say so. Don't promise these checks anywhere. The doctor's screen has no note for the two-salt-names gap.

**Biggest legal question:** our allergy, duplicate-medicine and maximum-dose alerts may count as clinical decision support. The owner has decided to sell Soma as clinic management software, not as medical software, and the Terms say so. That wording helps, but what the software does also counts. The drafts therefore do not promise that Soma is legally exempt. Ask the lawyer or CDSCO before paid launch.

## How the drafts treat the owner's 24 December instructions

| Instruction | In the drafts |
|---|---|
| Soma is a brand of AnAtom, which signs and bills | Every document names AnAtom. It is a sole proprietorship for now, and the owner's name is a placeholder |
| All client data and tool accounts belong to AnAtom, not a person | AnAtom's own business records and tool accounts are held by the business. **For patient records, the drafts say the clinic controls them and AnAtom only holds them.** The DPDP Act treats the clinic as the party that decides how the data is used, so a claim of ownership would conflict with that role |
| Soma can be moved or sold easily | Transfer clause with [30] days' notice. The buyer takes on the agreed price and privacy duties. A clinic that refuses can leave with its data and a refund |
| Everything can change | A change section in every document. An agreed price stays fixed for its price period, and weaker protection of patient data needs the clinic's written agreement |
| Clinics must not disclose their deal | Price and deal terms are private for both sides, for the order and [2] years after. The law, tax, advisers, honest reviews and safety reports are exceptions |
| Autopay for each clinic | One mandate for each clinic, set out in its order form |

**AnAtom is now a sole proprietorship.** The owner reports that Udyam registration was completed on 24 December 2026. A sole proprietorship [is not legally separate from its owner](https://cleartax.in/s/sole-proprietorship), so accounts and contracts legally belong to the owner, who is personally liable. Forming a company or LLP later would change that, and section 15 of the Terms lets contracts move to it. The suggested time is before going past one or two clinics, or before a sale. Ask the lawyer whether it should be before the first real patient.

## Facts needed from the owner

- [ ] Owner's full legal name and business address. The owner has given both, and they go only in the filled copies, not in this repository. The registered enterprise name is AnAtom Labs
- [ ] GSTIN, if registered
- [ ] Grievance officer: name, email, phone
- [ ] Mailboxes on `anatomlabs.in`: support, privacy, billing, legal, security. The drafts suggest these addresses, but none exists yet
- [ ] Phone and support hours
- [ ] Payment provider for autopay
- [ ] An order for each clinic: features, limits, price, price period and billing cycle
- [ ] Refund window (14 days proposed) and late-payment grace (15 days proposed)
- [ ] Data export window and backup expiry (30 days each proposed)
- [ ] Notice for changes and transfers (30 days proposed), and price secrecy after the order ends (2 years proposed)
- [ ] City for court jurisdiction
- [ ] Pilot dates, fee and liability amount
- [ ] Effective date and consent notice version

## Starting before a lawyer's review

On 24 December 2026 the owner chose to start with one clinic without legal advice, using typed records only. **None of these drafts has been reviewed.** Recording, automatic WhatsApp and autopay stay off. Annex A of the Pilot Agreement lists the checks for that clinic.

## Questions for the lawyer

1. Do the safety alerts make this a medical device?
2. Is a tick recorded by reception enough proof of consent, including for relatives in the room?
3. How long must OPD records be kept in the launch state, and how does that limit erasure?
4. Is the liability cap valid, and should data breaches have a higher one?
5. Which children's consent exemption applies to a clinic and to us?
6. Does our consent wording meet Rule 7 of the 2011 Rules for sending voice recordings to Google outside India?
7. Do Google Cloud's standard terms give "the same level of data protection", or do we need more, given that its staff may review flagged recordings and keep them for up to 90 days?
8. Does any state clinic law, medical council rule or ABDM policy restrict processing patient data abroad? The [ABDM policy we read](https://ia601700.us.archive.org/28/items/health_management_policy/health_management_policy.pdf) has no clear rule, and it may not be the latest version.
9. Does a relative who speaks in the room need to give separate consent for processing abroad?
10. Should a parent or guardian be able to agree to this for a child, or should children be left out of the pilot?
11. Is continued use after [30] days' notice enough to accept a change, or is a fresh click or signature needed for important ones?
12. Is the price secrecy clause enforceable, and is 2 years reasonable? The drafts set no fixed penalty.
13. When Soma moves to another business, can patient data move with notice and a right to leave, or must each clinic agree in writing first? Must patients be told or asked again?
14. Do the autopay terms fit the RBI rules and the chosen provider's contract?
15. When should AnAtom become a company or LLP, and which one? Should it be before the first real patient?
16. Should AnAtom register "Soma" as a trademark, and is the name free to use for medical software in India?
