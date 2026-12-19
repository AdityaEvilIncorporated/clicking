# 01 — Competitive Landscape

*Checked: December 19, 2026*

> **Summary:** Global ambient scribes (Abridge, Nuance DAX/Dragon Copilot, Heidi, Freed) are priced for US/Western clinics ($39–$600+/doctor/month) and lack Indian clinic workflows, Hinglish drug vocabularies, and ABDM/WhatsApp rails. Indian EMRs (Eka Care, Practo Ray, HealthPlix, MocDoc) own clinic management and are adding AI scribes (EkaScribe, HealthPlix H.A.L.O), but leave a clear wedge open: a **zero-friction, ambient-first clinic OS** built for 1–5 doctor Indian clinics where reception queue, Hinglish ambient Rx, and instant WhatsApp/print fan-out work out of the box in under 5 minutes—without per-doctor enterprise bloat or marketplace lock-in.

---

## 1. Global Ambient AI Scribes

| Product | Core Features | Pricing Model (Checked Dec 19, 2026) | Key Gaps for Indian Clinics |
| :--- | :--- | :--- | :--- |
| **[Abridge](https://www.abridge.com/)** | Deep native Epic EHR integration, structured SOAP notes, ambient order suggestions, linked evidence/citations, enterprise analytics. | Enterprise contracts averaging ~\$208/provider/month ([BastionGPT analysis](https://bastiongpt.com/), exact enterprise quotes vary — `UNVERIFIED` directly with Abridge sales). | US health-system pricing (~₹17,500+/mo/doctor); requires Epic/enterprise EHR; no Indian brand-generic drug mapping, ABDM, or WhatsApp Rx. |
| **[Microsoft Dragon Copilot (Nuance DAX)](https://www.microsoft.com/en-us/industry/health/microsoft-dragon-copilot)** | Unified Dragon dictation + DAX ambient AI; embedded in Epic/Cerner; multi-speaker & multilingual notes. | Reseller tiers ~\$369–\$600+/provider/month plus setup fees ([PatientNotes pricing roundup](https://patientnotes.ai/), `UNVERIFIED` direct Indian reseller quote). | Prohibitive cost for Indian OPDs; built for Western hospital EHRs, not front-desk token queues or A5 prescription printing. |
| **[Heidi Health](https://www.heidihealth.com/)** | 110+ languages, 200+ specialties, custom templates, "Ask Heidi" prompt edits, clinical evidence search. | Permanent free baseline tier; paid Clinician plans ~\$99–\$150+/user/month ([G2](https://www.g2.com/), [HealOS review](https://healos.ai/)). | Scribe-only (no queue, reception, billing, or pharmacy); weak coverage of Indian branded generics (e.g., *Augmentin 625 Duo*, *Pan-D*) and Hinglish code-switching. |
| **[Freed AI](https://www.getfreed.ai/)** | Self-serve outpatient scribe, Chrome/Edge extension to push notes into web EHRs, 50+ specialty templates, ICD-10 assist. | \$39/mo (Starter), \$79/mo (Core unlimited), \$104–\$119/mo (Premier) ([Freed pricing](https://www.getfreed.ai/)). | US outpatient billing/SOAP focus; no clinic OS (queue/reception/print), no WhatsApp delivery, no ABDM/NMC formatting. |

---

## 2. Indian Clinic Management & Ambient AI Products

| Product | Core Features | Pricing Model (Checked Dec 19, 2026) | Strengths & Gaps |
| :--- | :--- | :--- | :--- |
| **[Eka Care](https://www.eka.care/) + [EkaScribe](https://ekascribe.ai/)** | Doctor-first EMR, strong ABDM/ABHA (M1–M3) compliance, queue, WhatsApp booking/Rx, and **EkaScribe** (ambient SOAP notes, custom templates, "Ask AI" workspace). | Freemium baseline; doctor/practice tiers ~₹16,999–₹27,999+/year (some clinic bundles up to ₹1,00,000/yr) + WhatsApp credit fees ([Eka Care](https://www.eka.care/), [AppWizards](https://appwizards.in/), [Curaverto](https://curaverto.com/); standalone EkaScribe India pricing `UNVERIFIED`). | **Strongest Indian rival.** Deep ABDM stack, but UX has grown feature-dense across consumer + B2B apps; WhatsApp credits add friction; small clinics still complain of template/setup overhead. |
| **[HealthPlix](https://healthplix.com/) + H.A.L.O** | India's largest specialist EMR footprint; rich chronic-care history, DDI alerts, multi-language Rx, and **H.A.L.O** ambient voice-to-SOAP AI. | Per-doctor annual plans ~₹11,999/yr (Pro) to ₹17,999/yr (Elite) + 18% GST; H.A.L.O/Plix AI bundled in higher/custom tiers ([HealthPlix](https://healthplix.com/), [AppWizards](https://appwizards.in/); exact H.A.L.O add-on price `UNVERIFIED`). | Built for high-volume specialists typing/clicking fast on desktop; weak front-desk walk-in/QR experience compared to clinical focus; per-doctor pricing penalizes clinics with visiting consultants. |
| **[Practo Ray](https://www.practo.com/providers/clinics/ray)** | OPD scheduling, billing, e-Rx, tightly coupled to Practo consumer discovery marketplace. | ~₹999–₹1,500+/month per clinic (often annual) + ~1.8%–2% payment fees + Practo Reach/sponsored listing spend ([AppWizards](https://appwizards.in/), [MyEPrescription](https://myeprescription.in/)). | Doctors increasingly resent marketplace lock-in and lead-gen commissions; aging EMR UX; ambient AI is not the core workflow (`UNVERIFIED` if Practo has launched a full Hinglish ambient scribe). |
| **[MocDoc](https://mocdoc.com/)** | Modular HMS/CMS for polyclinics, hospitals, IPD, labs, and pharmacies. | Custom enterprise/modular quotes ([Medixar](https://medixar.ai/), exact pricing `UNVERIFIED`). | Too heavy for 1–5 doctor OPD clinics; long onboarding; legacy UI rather than AI-native. |
| **Emerging Indian Scribes & Lite EMRs** ([DocSays](https://docsays.in/), [Medabha](https://medabha.com/), [Arogyam.ai](https://arogyam.ai/), DrEaseHR-type tools) | Standalone ambient scribes or lightweight EMR overlays targeting Hinglish speech and local brands. | ~₹1,000–₹2,000/month or credit packs ([DocSays](https://docsays.in/), [PatientSquare](https://patientsquare.com/)). | Point solutions: standalone scribes force copy-pasting into another EMR/print tool, breaking the 30-second consultation wrap-up loop. |

*Hidden Indian SaaS friction:* Healthcare services in India are GST-exempt, so clinics **cannot claim input tax credit** on the 18% GST charged on SaaS subscriptions ([AppWizards](https://appwizards.in/)). Pricing must feel obviously worth the gross post-GST rupee outlay.

---

## 3. What Is Still Missing for Indian Small & Mid-Size Clinics (1–5 Doctors)

1. **True End-to-End "Tap Finish → Done" Loop:** Standalone scribes (Heidi, Freed, DocSays) stop at text; doctors still have to enter medicines, print on clinic letterhead, and push to reception. Legacy EMRs bolt AI onto cluttered click-heavy screens. Almost nobody nails **1-tap Start → Finish → verified Rx → simultaneous print + WhatsApp PDF + reception handoff**.
2. **Hinglish + Indian Brand-Generic Drug Precision:** Indian consultations mix Hindi, English, and regional languages mid-sentence (*"Subah khali pet Pan-D lena, aur bukhar aaye toh Dolo 650 SOS"*). Global scribes mangle Indian brand names, strengths, and schedules (`1-0-1`, `BD`, `HS`, `AC/PC`).
3. **Reception-to-Doctor Zero-Friction Handoff:** Small clinics run on high-velocity walk-ins (40–80 patients/day, 3–5 minutes/consult). Existing tools either ignore reception (scribe-only apps) or bury receptionists in hospital-grade registration forms.
4. **Patient-Friendly Plain-Language Output:** Patients leave with English medical jargon they cannot read. Virtually no Indian CMS automatically turns the approved Rx into a **bilingual plain-language summary** (*"What to take, when, and red-flag symptoms"*) delivered over WhatsApp with zero app install.
5. **Per-Clinic, Transparent Pricing for Visiting Consultants:** Per-doctor annual seats punish 2–5 doctor polyclinics with part-time/visiting specialists. A clinic-base plan + fair usage tier aligns better with how Indian clinics actually staff.

---

## 4. Opinionated Positioning Recommendation

- **Recommended Positioning:** Position **Clinic OS** as an **AI-native OPD Operating System for 1–5 doctor independent clinics and polyclinics**—not a standalone scribe and not a hospital HMS. Lead with **speed** (*"Walk-in to WhatsApp Rx in 3 minutes, zero typing"*), monetize at **₹1,499–₹2,499/clinic/month** (including up to 2 doctors + pooled scribe minutes, transparent add-on packs) rather than punitive per-doctor annual lock-ins.
- **Fallback Positioning:** If clinics refuse to rip-and-replace their existing EMR (e.g., loyal HealthPlix users), offer **"Clinic OS Scribe Mode"** as a standalone ₹799–₹999/doctor/month ambient Rx + WhatsApp/print tool with one-click copy/PDF export—then expand into front-desk queue later.
