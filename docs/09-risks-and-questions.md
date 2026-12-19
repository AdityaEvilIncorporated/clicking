# 09 — Top Risks, Mitigations & Pre-Build Discovery Questions

*Checked: December 19, 2026*

> **Summary:** Clinic OS will not fail because of missing features—it will fail if **(1) a single hallucinated dose destroys clinical trust**, **(2) doctors take longer fixing AI drafts than writing on paper**, or **(3) ASR + WhatsApp COGS exceed what Indian small clinics will pay (₹1,500–₹2,500/mo)**. Mitigate these structurally before writing app code, and validate your riskiest assumptions by asking 15 pointed questions to 8–10 real Indian doctors and receptionists this week.

---

## 1. Top 7 Risks & Concrete Mitigations

| Risk | Severity | How It Fails in Real Life | Concrete Mitigation |
| :--- | :--- | :--- | :--- |
| **1. Clinical Safety & Hallucinated Doses** | **Existential** | LLM invents `500mg BD` when doctor didn't say strength, or turns patient's old drug (*"pehle Crocin liya"*) into a new Rx; rushed doctor clicks Approve without noticing. | Strict `null`-on-omission schema; verbatim `source_quote` verification; mandatory RED blockers on missing strength/frequency; deterministic allergy & duplicate-salt checks; never auto-approve. |
| **2. Hinglish & Noisy-Room ASR Errors** | **Very High** | Ceiling fans, traffic horns, crying babies, and 3 family members talking simultaneously mangle Indian brand names (*Pan-D → Pandey*, *Telma 40 → Tel ma 40*). | Supply a ₹2,000 directional USB desk mic in onboarding; boost ASR/fuzzy matcher with each doctor's personal top-100 formulary; provide first-class **20-sec Quick Dictation** fallback. |
| **3. Doctor Trust & Workflow Friction** | **High** | Waiting 25 seconds after "Finish" or making 6 edits per Rx feels slower than a 15-second handwritten pad; doctor abandons app by 11 AM during peak OPD rush. | Target **< 10s** post-Finish latency; make structured Rx primary view (not wall-of-text transcript); add 1-click **Repeat Last Rx** and **letterhead margin calibration** for existing stationery. |
| **4. Medical Liability & Regulatory Exposure** | **High** | A wrong prescription leads to consumer-court scrutiny, or adding AI diagnostic tips crosses into **CDSCO Class B SaMD**, or missing bilingual consent violates **DPDP Rules 2025** (enforced May 13, 2027; [DPDP Act India](https://dpdpactindia.in/)). | Position strictly as **human-in-the-loop documentation software** (no AI diagnosis/dosing recommendations); log immutable `ai_draft` vs `doctor_approved` diff + audit trail; auto-delete raw audio in 72h; get lawyer-vetted clinic DPA + bilingual consent notice. |
| **5. Flaky Clinic Connectivity & Power Cuts** | **High** | Broadband drops mid-OPD; browser loses 8 minutes of recording and reception queue freezes. | 15-sec Opus chunked uploads (~1.25 MB/consult) + **`Dexie.js` IndexedDB local buffer** + automatic background sync on reconnect; allow manual template Rx + browser print even while offline. |
| **6. Unit Economics Squeeze** | **High** | Busy doctor does 1,000 consults/mo × 7 min × ₹0.59/min (Sarvam diarized) = **₹4,130/mo COGS** on a ₹1,999/mo SaaS plan—losing ₹2,100/mo on your best customers! | Benchmark **Gemini 2.5 Flash Native Audio** (~₹0.85/consult → ₹850/mo COGS); run client-side **VAD silence trimming** (-40% audio mins); nudge routine visits to 20-sec Quick Dictation; price with transparent fair-use minute tiers + top-up packs (remember 18% GST is non-creditable for clinics; [AppWizards](https://appwizards.in/)). |
| **7. Incumbent Distribution & Switching Cost** | **Medium-High** | Eka Care (EkaScribe) and HealthPlix (H.A.L.O) already sit on tens of thousands of doctors' desks and bundle ambient AI ([EkaScribe](https://ekascribe.ai/), [HealthPlix](https://healthplix.com/)). | Target **paper-first 1–5 doctor clinics** (vast majority of Indian OPDs still write on paper—zero EMR switching cost!) and polyclinics frustrated by per-doctor annual pricing; win on 5-minute onboarding + reception-to-WhatsApp speed. |

---

## 2. The 15 Most Important Discovery Questions (Ask Before Building Further)

Talk to **6–8 independent clinic doctors** (mix of GP, Physician, Pediatrician, Dermatologist/OBGYN) and **4–5 receptionists** *in person inside their clinics*—observe 30 minutes of real OPD before asking.

### Questions for Doctors (1–10)
1. **Current Workflow & Speed:** *"Walk me through your last 3 patients—how many seconds did writing the prescription take, and where does it slow you down most?"*
2. **Ambient vs. Quick Dictation Preference:** *"Would you keep a mic recording the whole patient conversation, or would you rather tap a button and speak a 15-second summary after the patient leaves?"*
3. **Patient Privacy Reaction:** *"How would your patients react to a small desk card saying an AI assistant is listening to draft the prescription—especially for gynecology, psychiatry, or sensitive complaints?"*
4. **Stationery & Printing Reality:** *"Do you print on blank A4/A5 sheets or pre-printed clinic letterheads? Do you have a printer inside your cabin or only at reception?"*
5. **Formulary Concentration:** *"Roughly how many unique medicine brands make up 80% of everything you prescribe in a typical week?"*
6. **Generic vs. Brand Tension:** *"How do you currently handle NMC's generic-name expectation—would printing `Brand Name (GENERIC SALT)` automatically help or bother you?"*
7. **Chronic Repeat Visits:** *"Out of 40 patients today, how many are follow-ups where you mostly repeat or tweak their last prescription?"*
8. **Current Software Frustrations:** *"Have you ever tried Practo, HealthPlix, Eka Care, or another EMR? If you stopped using it, what exact moment made you go back to paper?"*
9. **Deal-Breaker Error Tolerance:** *"If an AI draft gets 9 out of 10 fields right in 10 seconds, which 1 mistake would make you immediately uninstall it?"*
10. **Willingness to Pay & Buyer Economics:** *"What do you pay today for software/WhatsApp/printing? Would ₹1,500–₹2,500/month for the whole clinic (including reception + WhatsApp Rx) feel like a no-brainer, or what ROI would justify it?"*

### Questions for Receptionists & Clinic Owners (11–15)
11. **Check-In Bottleneck:** *"During the 6 PM rush when 8 patients walk in together, what takes the longest at your desk—new registration, finding old files, collecting fees, or managing impatient waiting patients?"*
12. **Family Phone Numbers:** *"How often do multiple family members (kids, parents, spouse) share the same phone number at check-in, and how do you tell them apart?"*
13. **QR Self-Check-In Reality Check:** *"If we put a QR standee at your counter, what % of your patients would actually scan and fill it out without asking you for help?"*
14. **Prescription & Fee Handoff:** *"After the doctor finishes, what happens physically—does the patient bring a paper slip back to your desk to pay, print, or book a follow-up? How often do patients walk out without paying?"*
15. **WhatsApp & Connectivity Reality:** *"Do patients ask for prescriptions on WhatsApp today? How often does your clinic Wi-Fi or power go down in a typical week, and what do you switch to when it does?"*

---

## 3. Opinionated Recommendation

- **Recommended Pre-Build Rule:** Do **not** write application code until you have shadowed at least **3 real OPD sessions** and heard answers to all 15 questions. Pay special attention to Questions 2, 4, 8, and 10—they will decide whether you lead with Ambient vs. Quick Dictate, blank vs. pre-printed PDFs, and ₹1,499 vs. ₹2,499 clinic pricing.
- **Fallback:** If you struggle to book cold doctor interviews, start with **2 family/friend doctors** and offer to sit silently for 1 hour to map their workflow in exchange for a free 3-month pilot—then ask each for 2 warm peer introductions.
