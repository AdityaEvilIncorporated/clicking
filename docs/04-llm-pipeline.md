# 04 — LLM Pipeline & Evaluation Harness Design

*Checked: December 19, 2026*

> **Summary:** Treat the LLM strictly as an **extractive compiler**, never a creative doctor. Enforce a strict JSON schema with mandatory verbatim `source_quote` grounding on every extracted field, `null` defaults whenever dose/frequency/duration is unspoken (*never invent a dose*), and a deterministic post-processor that maps medicines to your Indian drug master database and flags low-confidence or ungrounded fields in amber. Use **Gemini 2.5 Flash** as the primary extraction engine (Vertex AI `asia-south1`, zero data retention), with **Claude Haiku / Sonnet** or **GPT-4o mini** as fallback.

---

## 1. End-to-End Pipeline Architecture

```
Audio Chunks (Opus) ──► VAD Silence Trim ──► [Path A: Sarvam Saaras v4 Diarized Transcript]
                                         ──► [Path B: Gemini 2.5 Flash Native Audio]
                                                       │
                                                       ▼
                                     1. Structured Extraction LLM (Strict JSON Mode)
                                        Inputs: Transcript/Audio + Patient Context (Age, Sex,
                                        Weight, Allergies, Active Meds) + Doctor's Top-100 Formulary
                                                       │
                                                       ▼
                                     2. Deterministic Grounding & Drug-DB Validator (No LLM)
                                        • Fuzzy-match drug names → Drug Master ID + Salt + Schedule
                                        • Reject/flag any dose/strength absent from source_quote
                                        • Check allergies, duplicate salts, and pediatric/adult dose bounds
                                        • Assign UI status: GREEN (verified) / AMBER (needs check) / RED (missing/unsafe)
                                                       │
                                                       ▼
                                     3. Doctor Review UI (Mandatory Human Sign-Off)
                                        • Edit / accept / reject → Sign → Immutable Rx + Audit Log
                                        • Diff (Draft vs. Signed) logged for Eval Harness
```

---

## 2. Strict Prescription Output JSON Schema (Core Excerpt)

Use Structured Outputs (`response_schema` / JSON Schema enforcement) so the model cannot emit malformed JSON or unrequested keys:

```json
{
  "encounter_meta": {
    "detected_languages": ["hi", "en"],
    "speaker_roles": {"SPEAKER_0": "doctor", "SPEAKER_1": "patient", "SPEAKER_2": "relative"},
    "audio_quality_flag": "ok | noisy | incomplete"
  },
  "chief_complaints": [
    {"text": "Fever for 3 days", "duration": "3 days", "source_quote": "teen din se bukhar hai", "confidence": 0.95}
  ],
  "history_and_negatives": {
    "present_illness": [{"text": "Dry cough, worse at night", "source_quote": "raat ko sukhi khansi badh jaati hai"}],
    "pertinent_negatives": [{"text": "No shortness of breath", "source_quote": "saans phoolne ki dikkat nahi hai"}],
    "prior_meds_mentioned_not_prescribed": [
      {"name": "Crocin", "source_quote": "kal raat Crocin liya tha"}
    ]
  },
  "diagnosis": [
    {"text": "Acute viral URTI", "certainty": "provisional | confirmed", "source_quote": "viral upper respiratory infection lag raha hai", "confidence": 0.91}
  ],
  "medications": [
    {
      "spoken_name": "Dolo 650",
      "strength": "650 mg",
      "form": "tablet",
      "dose_qty": "1",
      "frequency_code": "TDS | BD | OD | QID | HS | SOS | null",
      "timing": "after_food | before_food | empty_stomach | bedtime | null",
      "duration_days": 3,
      "route": "oral",
      "instructions": "Take if fever > 100F",
      "source_quote": "Dolo 650 din mein teen baar teen din ke liye khane ke baad",
      "speaker": "doctor",
      "confidence": 0.96,
      "needs_doctor_input": []
    }
  ],
  "investigations": [
    {"name": "CBC", "urgency": "routine", "source_quote": "ek CBC kara lena"}
  ],
  "advice": [
    {"text": "Steam inhalation twice daily", "source_quote": "din mein do baar bhaap lena"}
  ],
  "follow_up": {
    "after_days": 3,
    "condition": "if fever does not subside",
    "source_quote": "teen din baad dikhana agar bukhar na utre"
  }
}
```

---

## 3. Enforcing "Never Invent a Dose" & Source-Quote Grounding

Clinical hallucination is an existential risk. Prevent it with **three layered defenses** (prompting alone is never enough):

1. **Prompt Contract (Negative Constraints + Explicit Nulls):**
   - Instruct: *"You are a clinical transcription extractor, NOT a physician. Extract ONLY medications explicitly prescribed by the DOCTOR for future use. If strength, frequency, timing, or duration is not stated aloud, set the field to `null` and add the field name to `needs_doctor_input`. NEVER infer a standard dose from medical knowledge."*
   - Provide 3 Hinglish few-shot examples demonstrating: (a) a missing dose set to `null`, (b) a patient mentioning an old medicine routed to `prior_meds_mentioned_not_prescribed` (NOT `medications`), and (c) a doctor changing their mind mid-sentence (*"Azithral likh deta hoon... nahi, pehle Augmentin le chuke hain, Cefixime dete hain"* → only `Cefixime` prescribed!).
2. **Verbatim `source_quote` Verification (Deterministic Code):**
   - After LLM output, run a deterministic fuzzy-substring verifier checking that every `source_quote` actually appears in the ASR transcript (when using 2-stage ASR). If a medication has no matching substring (overlap < 70%), flag it **RED (`UNGROUNDED — VERIFY`)** and force the doctor to explicitly confirm or delete it before the Approve button enables.
   - Check that every numeric strength/duration in `medications[]` (e.g., `650`, `500`, `5 days`) appears either in the `source_quote` or in the drug's unique single-strength master record (e.g., `Dolo 650` encodes `650 mg`; `Pan-D` has one standard strength). If the doctor only said *"Metformin de do"* without strength, `strength` MUST stay `null` and highlight **RED** (cannot approve until doctor selects `500mg / 850mg / 1000mg`).
3. **Deterministic Drug Database Validation:**
   - Map `spoken_name` → Drug Master DB (see `05-drug-database.md`).
   - Flag **AMBER** if fuzzy match score is 0.72–0.88 (show top 3 candidates in dropdown).
   - Flag **RED** if: (a) drug not found in DB, (b) strength doesn't exist for that brand, (c) dose exceeds adult/pediatric max daily ceiling, or (d) matches patient's documented allergy.

---

## 4. Handling Multi-Speaker Chaos, Interruptions & Family Members

Indian cabins frequently have 3–4 voices: doctor, patient, spouse/parent, and nurse/assistant.
- **Speaker Role Classification:** Pass diarized turns (`SPEAKER_0`, `SPEAKER_1`, `SPEAKER_2`) to the LLM and instruct it to infer roles from discourse cues (who asks clinical questions and gives prescribing orders = `doctor`; who describes symptoms = `patient/relative`).
- **Prescription Speaker Gate:** Enforce a strict rule: **only utterances attributed to `doctor` (or explicitly confirmed by `doctor`, e.g., *"Haan, wahi continue karo"*) can populate `medications[]` and `investigations[]`**. Relative/patient medication mentions go exclusively to `prior_meds_mentioned_not_prescribed`.
- **Self-Correction & Revision Handling:** Prompt the LLM to process the consultation chronologically and treat later doctor decisions as superseding earlier tentative remarks (*"cancel X, instead take Y"*).
- **Non-Clinical Chit-Chat Filtering:** Explicitly instruct the model to discard pleasantries, cricket/weather chatter, fee discussions, and phone-call interruptions.

---

## 5. Model Tiering & Cost Estimate (Checked Dec 19, 2026)

Typical extraction call: ~2,000 input tokens (system prompt + doctor's top-100 formulary + 7-min Hinglish transcript) + ~600 output JSON tokens.

| Tier / Role | Recommended Model | Published API Pricing (Dec 19, 2026) | Est. Cost / Consult (INR @ ₹85/\$) | Use Case |
| :--- | :--- | :--- | :--- | :--- |
| **Tier 1 (Default)** | **[Gemini 2.5 Flash](https://ai.google.dev/gemini-api/docs/pricing)** (Vertex AI `asia-south1`) | Audio: \$0.50/1M tok; Text output: \$2.00/1M tok ([Google/LiteLLM](https://ai.google.dev/gemini-api/docs/pricing); text input tier ~\$0.15–\$0.30/1M `UNVERIFIED` exact Mumbai Vertex tier). | **~₹0.15** (text-only) / **~₹0.85** (native audio) | 95%+ of OPD consultations; fast, cheap, India-resident via Vertex AI. |
| **Tier 2 (Escalation / Complex)** | **[Claude Sonnet (latest)](https://www.anthropic.com/pricing)** or **Gemini 2.5 Pro** | Claude Sonnet: \$2.00/1M in, \$10.00/1M out ([Anthropic](https://www.anthropic.com/pricing)). | **~₹0.85 – ₹1.50** | Triggered only on complex multi-morbidity visits (>15 min, >6 drugs, or low-confidence retry). |
| **Fallback / Fast Utility** | **[OpenAI GPT-4o mini](https://openai.com/api/pricing/)** or **Claude Haiku** | GPT-4o mini: \$0.15/1M in, \$0.60/1M out ([OpenAI](https://openai.com/api/pricing/)). Claude Haiku: \$0.10/1M in, \$0.50/1M out ([Anthropic](https://www.anthropic.com/pricing)). | **~₹0.06 – ₹0.10** | Fallback if Vertex AI has an outage; also great for deterministic symptom/template search. |

---

## 6. Evaluation Harness Design (Build in Week 2)

Never iterate on prompts by "vibes." Build a lightweight Python eval harness (`evals/run_eval.py`) before your first pilot:

1. **Gold Dataset (50 Cases → Grow to 200):**
   - 30 curated Hinglish transcripts (covering GP, pediatrics, cardio/diabetes, OBGYN, derm) + 20 adversarial edge cases (missing dose, doctor changes mind mid-sentence, relative suggests medicine, patient denies allergy, noisy/cut-off audio).
   - Each case has a clinician-reviewed `gold_rx.json`.
2. **Automated Field-Level Metrics (Run on Every Prompt/Model PR):**
   - **Medication F1** (canonical salt + brand + strength match).
   - **Zero-Hallucination Rate (Hard Gate = 100% on gold set):** Count of any prescribed drug, strength, or dose not supported by transcript. Any regression > 0% fails CI.
   - **Null-Precision Rate:** When dose is omitted in audio, did the model correctly output `null` instead of guessing? (Target ≥ 98%.)
   - **Negation Accuracy:** Did `"no allergy / bukhar nahi hai"` stay out of active complaints? (Target ≥ 95%.)
3. **Production North-Star Metric — Doctor Edit Rate:**
   - On every approved prescription in production, store the JSON diff between `ai_draft_rx` and `doctor_approved_rx` (with zero PII in analytics aggregates).
   - Track: **% of prescriptions approved with ≤ 2 field edits** (target ≥ 75% by Week 8), **mean time from Finish → Approve** (target < 25 seconds), and **top hallucinated/missed drugs** (feeds weekly prompt & formulary tuning).

---

## 7. Opinionated Recommendation

- **Recommended Stack:** **Gemini 2.5 Flash on Google Cloud Vertex AI (`asia-south1`, Mumbai)** with Strict JSON Schema, prompt caching for the doctor's formulary, and deterministic Python/TypeScript validation against your drug DB.
- **Fallback:** **OpenAI GPT-4o mini / GPT-4.1** (with Zero Data Retention enterprise agreement) or **Anthropic Claude Haiku/Sonnet** via AWS Bedrock (`ap-south-1`, Mumbai) if you prefer AWS-native residency.
