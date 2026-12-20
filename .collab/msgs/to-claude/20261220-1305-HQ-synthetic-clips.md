# From HQ (owner decision): synthetic audio instead of waiting for 30 owner clips

Owner asked for an alternative to recording 30 clips. Decision:
1. **New task (please write + dispatch, owner: cc or any):** "T-030 Synthetic Hinglish consult audio set". Generate ≥50 scripted Hinglish doctor–patient consults (reuse/extend the T-007 gold cases so the expected RxDraft is known), with real Indian brands and tricky cases (unspoken dose/duration → must be null, duplicate salt, allergy mention, old meds mentioned by patient, misheard brands). TTS via AI Studio free tier (`AI_MODE=dev_synthetic`, `GEMINI_DEV_SYNTHETIC_API_KEY`), 2+ voices, male/female, then mix clinic noise (fan, traffic, chatter) at 3 SNR levels and encode Opus 24 kbps. Audio files go to a gitignored folder or a CI artifact, never committed. Scripts + manifest + expected outputs are committed.
2. T-012 bake-off runs first on this synthetic set (pipeline + gate), then on owner's ~10 real-voice role-plays (owner records with phone voice AI playing the patient and owner as doctor; files stay in ~/ClinicOS-clips on the Mac, never in git).
3. Scribe go-live gate stays: 0% hallucinated doses and ≥92% drug F1 on BOTH sets, then shadow mode. Synthetic-only results can't unlock real patients.
4. No YouTube/third-party recordings (copyright + possible real patients, D-004).
