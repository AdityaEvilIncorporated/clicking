# 02 — Feature Gap Analysis & Prioritization

*Checked: December 19, 2026*

> **Summary:** Your feature list covers the core OPD loop well, but **5 clinical/operational gaps** would break real-world Indian clinic pilots if omitted (most notably: **vitals capture**, **family-member linking under one phone number**, **20-second post-visit dictation fallback**, **patient-level drug/allergy safety checks**, and **offline/bad-Wi-Fi resilience**). Conversely, **QR self-check-in, system template marketplaces, and 2FA** are premature for MVP and should be simplified or pushed to V1 so you ship in 10 weeks.

---

## 1. Review of Your Feature List (Missing, Wrong, or Premature)

### A. Critical Missing Features (Add to MVP or Early V1)
1. **Quick Vitals & Allergies Before Consultation (Currently V1 → Move to MVP):**
   - Indian GPs, pediatricians, and physicians almost always record BP, SpO2, temperature, pulse, and **weight** (mandatory for pediatric dosing) before or during consult. If the doctor cannot see vitals and known allergies on the consultation screen, the AI scribe also lacks context (e.g., weight-based dosing, hypertension trends).
2. **Multiple Patients per Phone Number (Missing):**
   - In India, a husband's or adult child's mobile number is routinely used for parents, spouse, and children. Treating `phone` as a unique primary key for `patients` will break on Day 1 at reception. Model `phone -> household/patients[]` with quick picker (`Ramesh (62M) / Sunita (58F) / Aarav (6M)`).
3. **20-Second "Quick Dictate" Mode (Mentioned as fallback → Make First-Class in MVP):**
   - Many Indian OPDs see 50–80 patients/day in 3-minute bursts with noisy fans, crying kids, and relatives talking over each other. Doctors will often prefer tapping **Dictate Summary** for 15 seconds right after the patient stands up (*"32M, fever 3 days, throat congested, viral URTI, Dolo 650 TDS 3 days, Azithral 500 OD 3 days, steam inhalation, review if fever persists"*). Treat ambient and quick-dictate as co-equal buttons.
4. **Pre-Printed Letterhead Calibration & Thermal/A5 Print Modes (Missing):**
   - Most Indian doctors already own stacks of **pre-printed A4/A5 letterheads** with clinic branding at the top and footer at the bottom. If your PDF forces a digital header on top of pre-printed stationery, they won't use it. Add configurable top/bottom margins (`mm`) and toggleable letterhead suppression.
5. **1-Click "Repeat Last Prescription" (Missing):**
   - 30–50% of GP/physician/diabetologist visits are chronic follow-ups (*"continue same meds, adjust Metformin"*). Copying the previous Rx and letting the scribe apply *only the delta* saves more time than transcribing from scratch.
6. **Basic Consultation Fee Marking at Reception (Currently V1 → Minimal MVP version):**
   - Even without full accounting/GST billing, receptionists collect ₹300–₹800 cash/UPI at check-in or checkout and need a 1-click **"Paid (Cash / UPI)"** toggle + end-of-day total so they don't keep a parallel paper register.

### B. Wrong or Risky Assumptions in the Current List
1. **"Send to Patient" via WhatsApp in MVP vs. WhatsApp in V1 (Contradiction):**
   - Your MVP tier says *"send to reception and patient"*, while V1 lists *"WhatsApp delivery"*. Resolve this now: in India, SMS links have terrible open rates and DLT template registration friction; **WhatsApp is the only channel patients actually open**. Put basic WhatsApp PDF delivery (or a `wa.me` 1-click share from reception as a zero-API pilot hack) in MVP.
2. **AI-Generated Plain-Language Patient Summary Without Doctor Review:**
   - Auto-sending an unreviewed LLM summary (*"what the doctor said, warning signs"*) is a clinical liability risk—if the LLM invents a warning sign or misstates a dose in Hindi, the doctor is liable. Make the plain-language summary **deterministic from the approved Rx JSON** (template-translated dosage schedule + doctor-approved advice) in MVP/V1, not free-form LLM prose.
3. **Side-by-Side Transcript + Note Review Screen:**
   - Doctors in busy OPDs do **not** read a 600-word Hinglish transcript for every patient. Showing the full transcript side-by-side wastes 50% of screen width. Instead, make the **structured Rx the primary view**, and surface the relevant **source audio quote on hover/click** (e.g., clicking a medicine highlights the 1-line quote and plays the 3-second audio clip).

### C. Premature for MVP (Defer or Simplify)
1. **QR Self-Check-In (MVP → Defer to V1):**
   - Sounds slick, rarely works in small Indian clinics on Day 1: elderly patients struggle, patients pick wrong symptoms, and receptionists still have to verify name/fee. Reception walk-in entry takes 10 seconds if built keyboard-first. Keep QR check-in for V1 once clinics have 50+ daily walk-ins.
2. **System Template Marketplace to Clone (MVP → Simplify):**
   - Don't build a template marketplace in MVP. Seed 15–20 hardcoded GP templates (URTI, Viral Fever, Gastritis, Hypertension follow-up, Type 2 DM, UTI, Acute Gastroenteritis) and let the doctor save any signed Rx as a personal template in 1 click.
3. **Doctor 2FA (TOTP/App) in MVP (Simplify to Phone OTP / Passkey):**
   - Indian doctors hate installing authenticator apps during onboarding. Use **WhatsApp/SMS OTP or Email Magic Link** for MVP; add TOTP 2FA in V1/ABDM audit prep.
4. **Estimated Wait Time Live Link (Reception list → Defer to V1):**
   - Requires calibration against variable consult times; wrong ETAs anger waiting patients more than simple token numbers.

---

## 2. Impact vs. Effort Matrix

| Suggestion | Category | Impact | Effort | Target Tier |
| :--- | :--- | :--- | :--- | :--- |
| Multi-patient per phone number (Family linking) | Fix / Core Data Model | **Very High** | Low | **MVP** |
| Pre-printed letterhead margin calibration (A4/A5) | Missing / Print | **Very High** | Low | **MVP** |
| 1-click "Repeat Last Rx" + Scribe delta | Missing / Delight | **Very High** | Low | **MVP** |
| 20-sec Quick Dictation button next to Ambient | Missing / Core UX | **Very High** | Low | **MVP** |
| Inline Vitals + Allergy bar on consult screen | Move from V1 → MVP | **High** | Low | **MVP** |
| Source-quote popover instead of 50/50 transcript split | UX Fix | **High** | Medium | **MVP** |
| Simple "Fee Paid: Cash / UPI" toggle + EOD tally | Minimal Billing | **High** | Low | **MVP** |
| Deterministic bilingual dosage table on Rx PDF (English + Hindi/regional) | Delight | **Very High** | Low | **MVP** |
| Defer QR Self-Check-In & Wait-Time ETA | Cut Scope | **High (saves 2 wks)** | Saves effort | **V1** |
| Upload old paper Rx / lab photo → AI pre-fills history | Delight | **Very High** | Medium | **V1** |
| Waiting-room TV / tablet token display (`Now Serving`) | Delight / Visibility | **Medium** | Low | **V1** |
| WhatsApp follow-up reminder with 1-tap re-book | Retention | **High** | Medium | **V1** |

---

## 3. "Delight" Features That Make Doctors Insist on Using Clinic OS

1. **Bilingual Visual Dosage Grid on the Prescription:** Automatically print `1 — 0 — 1` with **Sun / Moon icons** and Hindi/local-language instructions (*"सुबह और रात खाने के बाद — 5 दिन"*), generated deterministically from structured Rx fields. Patients love it; doctors look modern and get fewer phone calls asking *"kaise khana hai?"*.
2. **Snap-a-Photo of Old Prescriptions / Lab Reports (V1):** Patients walk in holding crumpled lab PDFs and old handwritten slips. Letting reception or the doctor snap a photo that extracts key abnormal labs (`HbA1c 8.4%`, `Creatinine 1.3`) and prior meds into the chart summary is pure magic.
3. **1-Tap "Save as My Protocol" + Auto-Learning Personal Formulary:** Every Indian doctor prescribes the same 40–60 favorite brands 80% of the time. Automatically ranking **this doctor's own prescribed brands** at the top of autocomplete and ASR biasing makes accuracy feel eerie within 1 week.
4. **Zero-Click Reception Print Queue + Instant WhatsApp:** The moment the doctor taps **Approve**, the prescription pops up on the receptionist's desk with an audible ping and a single **Print** button while the patient's phone buzzes with the WhatsApp PDF before they even walk out of the cabin.
5. **End-of-Day 10-Second WhatsApp Digest to Clinic Owner:** At 9 PM, send the doctor/owner a clean WhatsApp summary: *"Today: 42 patients (14 new, 28 follow-ups) · Collections: ₹21,000 (₹12,500 UPI, ₹8,500 Cash) · 9 follow-ups scheduled for tomorrow."*

---

## 4. Opinionated Recommendation

- **Recommended MVP Cut:** Ship **keyboard-fast Reception Walk-In + Queue + Multi-Patient Phone Lookup + Quick Vitals + Ambient & Quick-Dictate Scribe + Pre-Printed Letterhead Print + WhatsApp PDF Share + 1-Click Cash/UPI Fee Tally**. Cut QR self-check-in, full billing/refunds, wait-time ETAs, and template marketplaces from MVP.
- **Fallback:** If your first pilot doctor is a solo practitioner with no receptionist, allow a **Single-Screen Solo Mode** where the doctor adds a walk-in patient and starts the scribe in 2 clicks without touching a queue screen.
