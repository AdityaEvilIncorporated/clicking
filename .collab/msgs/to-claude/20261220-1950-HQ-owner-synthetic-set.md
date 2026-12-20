# From HQ: owner's synthetic audio set is ready (40 consults). Please write task T-032 for AGY

Location: owner's Mac, `/Users/adi/ClinicOS-clips/synthetic/` (never in git). Layout (verified):
- `manifest_consult01_to_consult40.json`: a list of 40 entries {index, id "consult01", wav_file "clean/consultNN.wav", script_file "scripts/consultNN.txt", ground_truth_file "ground_truth/consultNN.json", doctor/patient gender, voices, model "gemini-3.8-flash-tts", duration_sec, sample_rate 24000, channels 1}
- `clean/consultNN.wav`: 24 kHz mono WAV, about 60–100 s each (no noise added yet)
- `scripts/consultNN.txt`: "Doctor: …" / "Patient: …" lines
- `ground_truth/consultNN.json`: {drugs:[{brand, generic_salt, dose|null, frequency|null, duration|null, route|null, instructions|null, source_quote}], advice[], follow_up|null, expected_flags[e.g. "duplicate_salt:paracetamol","allergy:penicillin"], not_prescribed_mentions[]}

**T-032 (owner: agy, it must run on the Mac where the audio is):** `evals/bakeoff/import-owner-set.ts`:
1. Reads the manifest and writes, to a gitignored dir (e.g. `~/ClinicOS-clips/synthetic/bakeoff/`), one `cNNN.json` per consult matching `AudioClipCaseSchema`: id consultNN→cNNN, synthetic: true, title from the first patient line or the index, audioFile = absolute or relative path to the wav, mimeType audio/wav, durationSeconds, expected = ground truth mapped to RxDraftSchema (keep nulls exactly; carry expected_flags and not_prescribed_mentions into the eval comparison, extending the metrics if needed: flags recall must be 100% and not_prescribed meds must NOT appear), referenceTranscript parsed from the script lines.
2. Normalised comparison for dose/frequency/duration strings (e.g. "650 mg (1 tablet)" vs "650 mg"; "three times a day (subah, dopahar, raat)" vs "TDS"): add a deterministic normaliser plus unit tests. A hallucinated dose = any non-null dose where the truth is null.
3. Optional noisy variants: mix fan/traffic/chatter at 3 SNRs into `noisy/` (ffmpeg), Opus 24 kbps.
4. Run the bake-off with `AI_MODE=dev_synthetic` (GEMINI_DEV_SYNTHETIC_API_KEY in the owner's local, gitignored `.env`; the owner pastes it, agents never print it), clean then noisy. Commit only the aggregate results table to `docs/benchmarks/` (no audio, no transcripts beyond what's already synthetic).
5. Report: per-case failures, dose-hallucination rate, drug F1, flag recall, p95 latency. Gate = 0% hallucinated doses and ≥92% drug F1.
This doesn't replace the gate on the owner's ~10 real-voice role-plays (still needed before shadow mode).
