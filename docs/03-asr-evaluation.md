# 03 — ASR Evaluation for Hinglish Medical Conversations

*Checked: December 19, 2026*

> **Summary:** For Indian Hinglish OPD consultations, **Sarvam AI Saaras v4** is the recommended primary ASR: it is natively trained on Indian accents and mid-sentence Hindi-English code-switching, supports keyterm prompting and batch speaker diarization, bills per-second in INR (~₹4.13 for a 7-minute diarized consult), and keeps data inside India. Use **Google Cloud Speech-to-Text (Chirp 3)** or **Gemini 2.5 Flash Native Audio** as the benchmark challenger and fallback. Do **not** rely solely on raw ASR for drug names—pair ASR keyterm boosting with LLM post-correction and fuzzy matching against the doctor's formulary.

---

## 1. Candidate Comparison (Checked December 19, 2026)

*Assumptions for cost column: 7-minute average Indian OPD consultation; USD/INR ≈ ₹85 (`UNVERIFIED` live spot rate on check date; adjust for FX). Per-minute API prices below reflect published rates as of check date.*

| Engine / Model | Hinglish & Indian Accents | Speaker Diarization | Keyterm / Biasing | Published Pricing | Est. Cost / 7-Min Consult | Latency (Post-Consult) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **[Sarvam AI — Saaras v4](https://www.sarvam.ai/)** | **Best-in-class** for 22 Indian languages + Indian English; native `codemix` output mode. | Yes (Batch API) | Yes (keyterm prompting) | ₹0.49/min std; **₹0.59/min** w/ diarization PAYG (billed per sec; down to ₹0.47/min on Business tier) ([Sarvam / Dograh pricing](https://www.sarvam.ai/)). | **₹3.43 – ₹4.13** | Fast batch (~3–8s for 7m audio; `UNVERIFIED` exact p95) |
| **[AI4Bharat IndicConformer](https://github.com/AI4Bharat)** | Strong on pure Hindi & 22 Indian languages (MIT license); weaker out-of-the-box on casual Hinglish code-switching without fine-tuning ([IITM/AI4Bharat](https://ai4bharat.iitm.ac.in/)). | No (must pair with `pyannote.audio`) | Custom LM / shallow fusion only | Free weights (MIT); self-hosted GPU infra (~₹40–₹90/hr T4/L4; `UNVERIFIED` exact amortized cost). | **₹0.30 – ₹1.00** at high scale (high ops overhead at MVP) | ~3–6s on L4 GPU (requires managing GPU autoscale) |
| **[Google Cloud STT — Chirp 3](https://cloud.google.com/speech-to-text)** | Very strong Indian English + Hindi + regional accents across 100+ locales. | Yes (Batch `BatchRecognize` mode primarily; [Google Cloud Docs](https://cloud.google.com/speech-to-text)). | Yes (Phrase-set speech adaptation) | \$0.016/min Standard; **\$0.003/min** Dynamic Batch ([Google Cloud pricing](https://cloud.google.com/speech-to-text/pricing)). | **₹9.52** (Standard) / **₹1.79** (Dynamic Batch) | Standard ~5–10s; Dynamic Batch variable (minutes, unsuitable for live OPD) |
| **[Deepgram Nova-3](https://deepgram.com/)** | Good multilingual code-switching (`output_script=latin` supported), though less specialized on regional Indian accents than Sarvam ([Deepgram](https://deepgram.com/)). | Yes (streaming & pre-recorded, `diarize=true`) | Yes (Keyterm prompting) | \$0.0043/min pre-recorded; \$0.0048–\$0.0077/min streaming ([Deepgram pricing](https://deepgram.com/pricing)). | **₹2.56** (pre-recorded) – **₹4.58** (streaming) | **Ultra-fast** (~1–3s for 7m pre-recorded) |
| **[ElevenLabs Scribe v2 / Live](https://elevenlabs.io/)** | Strong global conversational accuracy across accents; Hindi supported ([ElevenLabs](https://elevenlabs.io/)). | Yes | Limited medical biasing (`UNVERIFIED`) | ~\$0.22–\$0.39/hr (~\$0.0037–\$0.0065/min async) ([ElevenLabs / LLMAPI](https://elevenlabs.io/)). | **₹2.20 – ₹3.87** | Fast (~150ms Live; few seconds async) |
| **[Whisper Large v3 Turbo](https://huggingface.co/openai/whisper-large-v3-turbo)** (via Groq / self-host) | Surprisingly strong casual Hinglish code-switching; prone to hallucinations on silence/noise and mishears Indian drug brands. | No (needs separate diarization) | Prompt conditioning (224-token limit) | MIT open weights; ~\$0.04/hr (~\$0.00067/min) on [Groq](https://groq.com/pricing/) (~\₹0.02–₹0.06/min). | **₹0.40** (without diarization) | **Blazing fast** (~1–2s on Groq) |
| **Native Audio LLMs ([Gemini 2.5 Flash](https://ai.google.dev/gemini-api/docs/pricing))** | End-to-end audio-to-JSON! Preserves tone, pauses, and clinical context; handles Hinglish + drug names well because LLM pharmacology knowledge disambiguates acoustics. | Implicit (prompt-instructed speaker labeling; less rigid timestamps than dedicated ASR) | Full system-prompt injection (e.g., doctor's top 100 brands!) | \$0.50 / 1M audio input tokens (25 tok/sec = 1,500 tok/min → **\$0.00075/min**) + \$2.00/1M output tokens ([Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing)). | **₹0.65 – ₹1.10** total (audio + structured JSON output!) | ~4–10s end-to-end (no second LLM hop needed!) |

---

## 2. Why Dedicated ASR + LLM vs. Native Audio LLM Matters

There is a crucial architectural trade-off here:

1. **Two-Stage (Sarvam Saaras v4 → LLM):**
   - *Pros:* True word-level timestamps and speaker diarization (needed for clicking a medicine and playing the exact 3-second source clip), clean audit transcript saved in DB, Indian-sovereign ASR vendor, decoupled debugging (you know whether an error was ASR or LLM).
   - *Cons:* Higher combined cost (~₹4.13 ASR + ~₹0.30 LLM ≈ **₹4.43/consult**) and two failure points (if ASR outputs *"Azithro"* as *"Ajit roll"*, the LLM must guess).
2. **Single-Stage Native Audio LLM (Gemini 2.5 Flash in `asia-south1` Mumbai via Vertex AI):**
   - *Pros:* **4× cheaper** (~₹0.85/consult total), hears acoustics directly with full medical knowledge + the doctor's 100-brand formulary in the system prompt, and drastically reduces phonetic drug mangling.
   - *Cons:* Harder to guarantee exact millisecond timestamps for source-quote audio playback; speaker attribution can drift in noisy 3-speaker rooms; vendor lock-in to Google Vertex AI.

**Key insight:** You don't have to guess—your Week 1–2 benchmark should directly test **Sarvam Saaras v4 + LLM** against **Gemini 2.5 Flash Native Audio** on real Hinglish clinic audio.

---

## 3. Benchmark Plan (Run Before Committing)

Do **not** judge models on generic English WER (Word Error Rate). A model with 6% WER that turns *"Telma 40"* into *"Tel ma 40"* or *"Glimepiride 2mg"* into *"Glymipride 20mg"* is clinically dangerous.

### Test Dataset (30 Recordings, ~3.5 Hours Total)
- **Source:** Record 20 simulated Hinglish OPD consultations (you + 1–2 friendly doctors reading realistic Indian cases: GP, pediatrics, diabetes/cardio, dermatology, ENT) + 10 consented real consultations (with ceiling fan noise, phone rings, and a family member interrupting).
- **Audio Capture:** Record via the actual browser `MediaRecorder` (`audio/webm;codecs=opus` @ 16kHz/24kHz) on a cheap laptop mic and a ₹1,500 USB desk mic (e.g., Fifine/Boya)—never studio microphones.
- **Ground Truth:** Manually annotate every recording with: (a) verbatim transcript, (b) exact list of mentioned **drug brands/generics**, **strengths/doses**, **frequencies**, **durations**, and **clinical negated statements** (*"no chest pain"*, *"sugar nahi hai"*).

### Metrics (Ranked by Priority)
1. **Drug Name Entity Recall & Precision (Primary KPI — target ≥ 92% before fuzzy match, ≥ 98% after formulary matching):** Exact/canonical match of top 200 Indian brands + generics (*Augmentin 625, Pan-D, Dolo 650, Montair LC, Telma H, Glycomet GP2, Allegra 120, Shelcal 500, Ecosprin AV 75*).
2. **Dose & Frequency Accuracy (Safety KPI — target ≥ 97%):** Catching `5mg` vs `50mg`, `OD` vs `BD` vs `TDS`, `khali pet` (AC) vs `khane ke baad` (PC), and pediatric ml/drops.
3. **Speaker Role Attribution F1 (Target ≥ 90%):** Correctly distinguishing Doctor instructions from Patient/Relative past-medication mentions (*"Pehle main Pan-40 le raha tha"* vs doctor prescribing *"Pan-D lena"*).
4. **End-to-End p95 Latency (Target < 12 seconds after tapping Finish):** If a doctor waits 30 seconds after the patient stands up, they will abandon the scribe.
5. **Cost per Consultation (Target < ₹5/consult; ideal < ₹2/consult):** At 40 patients/day × 26 days = 1,040 consults/month, ₹4.50/consult = ₹4,680/month COGS (unsustainable on a ₹1,999/mo plan!), whereas ₹1.00/consult = ₹1,040/month COGS (healthy gross margin).

---

## 4. Unit Economics Reality Check

Look closely at the math above:
- **1 busy Indian doctor = 1,000 consults/month** (40/day × 25 days) × ~5–7 min audio = **5,000–7,000 audio minutes/month**.
- At Sarvam's ₹0.59/min PAYG, 6,000 mins = **₹3,540/month** per doctor—which exceeds a ₹1,999/mo SaaS price unless you:
  1. **Use VAD (Voice Activity Detection)** client-side or pre-upload to strip silence/waiting gaps (typically cuts billed audio by 35–45%!).
  2. **Promote Quick Dictation (20–30 sec)** for routine 2-minute visits (cuts cost by 90%!).
  3. **Use Gemini 2.5 Flash Native Audio** (~₹0.85/consult → **₹850/month** for 1,000 consults!) if it passes the benchmark.

---

## 5. Opinionated Recommendation

- **Recommended Primary Architecture:** Start your Week 1 benchmark head-to-head between **Gemini 2.5 Flash Native Audio (Vertex AI `asia-south1` Mumbai)** and **Sarvam AI Saaras v4 (with client-side Silero VAD silence trimming)**.
  - **Pick Gemini 2.5 Flash Native Audio as default** *if* it hits ≥ 92% drug accuracy and < 10s p95 latency in your 30-clip benchmark—because its **~₹0.85/consult** unit economics make ₹1,999/month clinic pricing profitable without crippling usage caps.
  - **Pick Sarvam Saaras v4 (Batch + Diarization)** *if* Gemini struggles with heavy regional accents (Marathi/Tamil/Bengali-accented Hindi) or noisy 3-speaker rooms, and negotiate Sarvam volume tiers + aggressive VAD trimming.
- **Fallback:** **Deepgram Nova-3** (pre-recorded, `diarize=true`, keyterm prompting) for fast sub-3s fallback during provider outages, or **Whisper Large v3 Turbo on Groq** for ultra-cheap 20-second Quick Dictation mode (where diarization isn't needed because only the doctor is speaking).
