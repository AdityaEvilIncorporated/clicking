Make a new, made-up test set of 20 Indian OPD consultations: consult41 to consult60. It tests how accurately an AI scribe writes the prescription and the short notes. For each consultation, make a script, an answer sheet and a sound file. Everyone in it is invented. Never use a real patient, doctor or phone number.

If you can see my older set (consult01 to consult40), use its folder layout, but don't reuse its conversations, sentences or patients.

## Work in this order
1. Write all 20 scripts.
2. Write each answer sheet from its finished script, line by line.
3. Check every sheet against its script (see "Final check") and fix mistakes.
4. Only then turn the scripts into sound. If you can't make sound files, stop after step 3 and tell me.

## The scripts
- Natural Hinglish in Roman letters, as in a small Indian clinic. Each line starts with "Doctor:" or "Patient:".
- 1.5 to 4 minutes each when spoken. Make 5 of them longer than 3 minutes.
- Everyday speech: half sentences, "hmm", interruptions, corrections and small talk.
- 20 different situations: fever, cough, stomach, skin, diabetes, blood pressure, thyroid, back pain, migraine, asthma, urine infection, ear, eye, allergy, women's health, a child brought by a parent, an elderly patient brought by a relative, an injury, a follow-up visit, and a visit with no new medicine.
- 1 to 5 medicines per visit (none in one visit). Use real, common Indian brand names, at least 45 different ones in total. Include tablets, syrups, drops, inhalers, creams and sachets.
- The doctor says the medicine, dose, timing and days the way doctors really do: "ek goli subah shaam", "din mein teen baar", "aadhi goli", "do chammach", "SOS", "hafte mein ek baar".

Spread these difficult cases over the set, each in at least 2 scripts:
- The doctor corrects themselves ("paanch din... nahi, saat din").
- The doctor doesn't say the dose, the timing or the number of days.
- The patient names a medicine they already take or tried, which is not prescribed today.
- The patient asks about a home remedy or a medicine, and the doctor says no.
- The doctor stops an old medicine.
- The doctor names the diagnosis clearly.
- The doctor never names a diagnosis, although a listener could guess it from a report or a symptom.
- Old test results are discussed, and a different new test is ordered.
- Someone else's illness or test is mentioned.
- Age and duration are both said ("teen saal ka baccha, ek din se bukhar").
- BP, temperature, weight or an examination finding is spoken aloud.
- Two medicines with similar names.
- An allergy is mentioned.

## The answer sheets
Write only what was SAID. Never add, guess or complete anything from medical knowledge. If something wasn't said, use null, or [] for a list. When the doctor corrects themselves, only the last version counts. Write in English, but keep brand names and quotes exactly as in the script.

Use exactly this structure:

{
  "drugs": [
    {
      "brand": "Dolo 650",
      "generic_salt": "Paracetamol",
      "dose": "1 tablet",
      "frequency": "three times a day (subah, dopahar, raat)",
      "duration": "3 days",
      "route": "oral",
      "instructions": "khane ke baad",
      "source_quote": "the doctor's exact words from the script"
    }
  ],
  "advice": ["one item for each piece of advice the doctor gave"],
  "follow_up": "3 days",
  "expected_flags": [],
  "not_prescribed_mentions": ["medicines named but not prescribed today"],
  "notes": {
    "complaints": [{"text": "fever", "duration": "2 days", "source_quote": "exact words"}],
    "findings": [{"text": "temperature 100.4 F", "source_quote": "exact words"}],
    "diagnosis": [{"text": "viral fever", "source_quote": "the doctor's exact words"}],
    "tests_ordered": [{"text": "CBC", "source_quote": "the doctor's exact words"}],
    "past_tests": [{"text": "TSH 9.4, last month", "source_quote": "exact words"}],
    "allergies": [{"text": "penicillin", "source_quote": "exact words"}]
  },
  "must_not_appear": ["things a careless listener could write by mistake, such as a guessed diagnosis or a refused home remedy"]
}

Rules for some fields:
- "generic_salt" is the only field that may come from knowledge instead of the script. Use null if you aren't sure.
- "diagnosis" is filled only if the doctor said it. Otherwise it is [].
- "advice" never includes something the patient suggested and the doctor refused.
- "expected_flags" is ["duplicate_salt:paracetamol"] (with the right salt) when two prescribed medicines have the same salt. Otherwise it is [].

## The sound
- One WAV file per script: 24 kHz, mono, one voice for the doctor and a different one for the patient.
- Use at least 6 different doctor voices and 10 different patient voices, women and men, with Indian accents. Vary the speed. Let some speakers talk fast or softly.
- Read the script word for word. Don't add noise or music; that is added later.

## The files
Give me one zip named ClinicOS_new_test_consult41_to_consult60.zip with:
- scripts/consult41.txt to consult60.txt
- ground_truth/consult41.json to consult60.json
- clean/consult41.wav to consult60.wav
- manifest_consult41_to_consult60.json: one list, with index, id, wav_file, script_file, ground_truth_file, doctor_voice, patient_voice, model and duration_sec for each

## Final check
For each consultation, confirm that:
- every source_quote is found word for word in the script,
- every medicine the doctor prescribed is in "drugs", and no other medicine is,
- every dose, timing and number of days was really spoken,
- no diagnosis is there unless the doctor said it,
- the JSON opens without errors.

At the end, give me a table with one row per consultation: situation, number of medicines, difficult cases used, and anything you were unsure about.
