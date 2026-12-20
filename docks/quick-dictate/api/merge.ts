import type { RxDraft, RxDraftDrug } from '@clinic-os/schemas';
import type { ScribeDraft } from '@clinic-os/scribe';

/*
 * Pure merge helper (T-023): folds a quick-dictated ScribeDraft into the doctor's current working
 * RxDraft without wiping any manual edits the doctor has already made.
 */

const norm = (value: string | null | undefined): string =>
  (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

function medKey(med: Pick<RxDraftDrug, 'brand' | 'generic_salt'>): string {
  const brand = norm(med.brand);
  if (brand !== '') return `b:${brand}`;
  return `g:${norm(med.generic_salt)}`;
}

function cloneMed(m: RxDraftDrug): RxDraftDrug {
  return {
    brand: m.brand,
    generic_salt: m.generic_salt,
    dose: m.dose,
    frequency: m.frequency,
    duration:
      m.duration !== null && typeof m.duration === 'object' ? { ...m.duration } : m.duration,
    route: m.route,
    instructions: m.instructions,
    source_quote: m.source_quote,
    confidence: m.confidence,
  };
}

/** Creates an empty valid RxDraft (used as a starting baseline when no draft exists yet). */
export function createEmptyRxDraft(): RxDraft {
  return {
    chief_complaints: [],
    diagnosis: [],
    investigations: [],
    advice: [],
    prior_meds_mentioned_not_prescribed: [],
    follow_up: null,
    audio_quality: null,
    medications: [],
  };
}

/**
 * Merges `incoming` (from quick dictation) into `current` (doctor's working draft).
 * - Preserves all existing manual edits in `current` (never overwrites non-null fields).
 * - Deduplicates matching complaints, diagnoses, investigations, advice, and prior meds.
 * - For a medication matching an existing row by normalized brand (or salt when brand is null),
 *   only fills fields that are currently `null`; otherwise appends the dictated medication.
 */
export function mergeDictatedDraft(current: RxDraft, incoming: ScribeDraft): RxDraft {
  const src = incoming.rx;

  const complaintKeys = new Set(current.chief_complaints.map((c) => norm(c.text)));
  const chief_complaints = [
    ...current.chief_complaints.map((c) => ({ ...c })),
    ...src.chief_complaints
      .filter((c) => {
        const k = norm(c.text);
        if (k === '' || complaintKeys.has(k)) return false;
        complaintKeys.add(k);
        return true;
      })
      .map((c) => ({ ...c })),
  ];

  const diagKeys = new Set(current.diagnosis.map((d) => norm(d.text)));
  const diagnosis = [
    ...current.diagnosis.map((d) => ({ ...d })),
    ...src.diagnosis
      .filter((d) => {
        const k = norm(d.text);
        if (k === '' || diagKeys.has(k)) return false;
        diagKeys.add(k);
        return true;
      })
      .map((d) => ({ ...d })),
  ];

  const invKeys = new Set(current.investigations.map((i) => norm(i.name)));
  const investigations = [
    ...current.investigations.map((i) => ({ ...i })),
    ...src.investigations
      .filter((i) => {
        const k = norm(i.name);
        if (k === '' || invKeys.has(k)) return false;
        invKeys.add(k);
        return true;
      })
      .map((i) => ({ ...i })),
  ];

  const adviceKeys = new Set(current.advice.map((a) => norm(a.text)));
  const advice = [
    ...current.advice.map((a) => ({ ...a })),
    ...src.advice
      .filter((a) => {
        const k = norm(a.text);
        if (k === '' || adviceKeys.has(k)) return false;
        adviceKeys.add(k);
        return true;
      })
      .map((a) => ({ ...a })),
  ];

  const priorKeys = new Set(current.prior_meds_mentioned_not_prescribed.map((p) => norm(p.name)));
  const prior_meds_mentioned_not_prescribed = [
    ...current.prior_meds_mentioned_not_prescribed.map((p) => ({ ...p })),
    ...src.prior_meds_mentioned_not_prescribed
      .filter((p) => {
        const k = norm(p.name);
        if (k === '' || priorKeys.has(k)) return false;
        priorKeys.add(k);
        return true;
      })
      .map((p) => ({ ...p })),
  ];

  const medications = current.medications.map(cloneMed);
  const existingByKey = new Map<string, number>();
  medications.forEach((m, idx) => {
    const k = medKey(m);
    if (!existingByKey.has(k)) existingByKey.set(k, idx);
  });

  for (const dictated of src.medications) {
    const k = medKey(dictated);
    const hitIndex = existingByKey.get(k);
    if (hitIndex === undefined) {
      existingByKey.set(k, medications.length);
      medications.push(cloneMed(dictated));
      continue;
    }
    const existing = medications[hitIndex];
    if (!existing) continue;
    // Never overwrite manual edits: only fill fields that were still null.
    medications[hitIndex] = {
      brand: existing.brand ?? dictated.brand,
      generic_salt: existing.generic_salt ?? dictated.generic_salt,
      dose: existing.dose ?? dictated.dose,
      frequency: existing.frequency ?? dictated.frequency,
      duration:
        existing.duration ??
        (dictated.duration !== null && typeof dictated.duration === 'object'
          ? { ...dictated.duration }
          : dictated.duration),
      route: existing.route ?? dictated.route,
      instructions: existing.instructions ?? dictated.instructions,
      source_quote: existing.source_quote ?? dictated.source_quote,
      confidence: existing.confidence ?? dictated.confidence,
    };
  }

  let follow_up = current.follow_up ? { ...current.follow_up } : null;
  if (follow_up === null && src.follow_up !== null) {
    follow_up = { ...src.follow_up };
  } else if (follow_up !== null && src.follow_up !== null) {
    follow_up = {
      after_days: follow_up.after_days ?? src.follow_up.after_days,
      condition: follow_up.condition ?? src.follow_up.condition,
      source_quote: follow_up.source_quote ?? src.follow_up.source_quote,
    };
  }

  return {
    chief_complaints,
    diagnosis,
    investigations,
    advice,
    prior_meds_mentioned_not_prescribed,
    follow_up,
    audio_quality: src.audio_quality ?? current.audio_quality,
    medications,
  };
}
