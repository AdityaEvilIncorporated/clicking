import { Field, FilledButton, WordAction } from '@clinic-os/ui';
import { useState, type FormEvent } from 'react';
import {
  RecordVitalsInputSchema,
  type RecordVitalsInput,
  type VitalsEntryRecord,
} from '../api/schemas';
import { recordVitalsEntry, VitalsApiError } from './api-client';

export interface VitalsEntryFormProps {
  patientId: string;
  encounterId?: string | null;
  submitLabel?: string;
  /** The save button is the main action of its area. */
  main?: boolean;
  onCancel?: () => void;
  fetcher?: typeof fetch;
  onRecorded?: (result: {
    entry: VitalsEntryRecord;
    synced_patient_weight: boolean;
    synced_encounter_vitals: boolean;
  }) => void;
}

const FIELDS = [
  ['bp', 'BP'],
  ['temp', 'Temp °F'],
  ['pulse', 'Pulse'],
  ['weight', 'Weight kg'],
  ['spo2', 'SpO2 %'],
  ['height', 'Height cm'],
] as const;
type FieldId = (typeof FIELDS)[number][0];
const EMPTY: Record<FieldId, string> = {
  bp: '',
  temp: '',
  pulse: '',
  weight: '',
  spo2: '',
  height: '',
};

const BP_WORDS = 'Write both numbers, like 120/80';
/** The field a refused value came from, and what a person should type instead. */
const PROBLEMS: Readonly<Record<string, readonly [FieldId, string]>> = {
  bp_sys: ['bp', 'Upper number: 40 to 300'],
  bp_dia: ['bp', 'Lower number: 20 to 200, and below the upper one'],
  temp_f: ['temp', 'Between 85 and 115'],
  pulse: ['pulse', 'Whole number, 20 to 260'],
  weight_kg: ['weight', 'Between 0.1 and 400'],
  spo2: ['spo2', 'Whole number, 40 to 100'],
  height_cm: ['height', 'Between 1 and 250'],
};

/** null: left empty. NaN: not a number, which the schema then refuses. */
const numberOf = (raw: string): number | null => (raw.trim() ? Number(raw.trim()) : null);

/** The vitals as plain fields. What can't be read is said beside its field and never saved. */
export function VitalsEntryForm({
  patientId,
  encounterId = null,
  submitLabel = 'Save vitals',
  main = false,
  onCancel,
  fetcher,
  onRecorded,
}: VitalsEntryFormProps) {
  const [draft, setDraft] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<Partial<Record<FieldId, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(null);
    setProblems({});

    if (Object.values(draft).every((v) => !v.trim())) {
      setError('Enter at least one value.');
      return;
    }
    const bp = /^(\d{1,3})\s*\/\s*(\d{1,3})$/.exec(draft.bp.trim());
    if (draft.bp.trim() && !bp) {
      setProblems({ bp: BP_WORDS });
      return;
    }
    const payload: RecordVitalsInput = {
      patient_id: patientId,
      ...(encounterId ? { encounter_id: encounterId } : {}),
      bp_sys: bp ? Number(bp[1]) : null,
      bp_dia: bp ? Number(bp[2]) : null,
      temp_f: numberOf(draft.temp),
      weight_kg: numberOf(draft.weight),
      pulse: numberOf(draft.pulse),
      spo2: numberOf(draft.spo2),
      height_cm: numberOf(draft.height),
    };

    const parsed = RecordVitalsInputSchema.safeParse(payload);
    if (!parsed.success) {
      const found: Partial<Record<FieldId, string>> = {};
      for (const issue of parsed.error.issues) {
        const problem = PROBLEMS[String(issue.path[0])];
        if (problem) found[problem[0]] ??= problem[1];
      }
      setProblems(found);
      if (Object.keys(found).length === 0) setError('Check the values.');
      return;
    }

    setSaving(true);
    try {
      const res = await recordVitalsEntry(parsed.data, fetcher);
      setDraft(EMPTY);
      setSaved(
        res.synced_encounter_vitals
          ? 'Vitals saved. The doctor sees them in this visit.'
          : 'Vitals saved to the patient’s history. They have no open visit now.',
      );
      onRecorded?.(res);
    } catch (err) {
      setError(
        err instanceof VitalsApiError && err.code === 'patient_not_found'
          ? 'This patient was not found in the clinic.'
          : 'The vitals were not saved. Try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  const Save = main ? FilledButton : WordAction;
  return (
    <form
      aria-label="Vitals"
      noValidate
      onSubmit={(e) => void handleSubmit(e)}
      className="flex min-w-0 flex-col gap-2 font-soma text-soma-md text-soma-ink"
    >
      <div className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-x-5 gap-y-2">
        {FIELDS.map(([id, label]) => (
          <Field
            key={id}
            label={label}
            inputMode={id === 'bp' ? 'text' : 'decimal'}
            autoComplete="off"
            value={draft[id]}
            onChange={(e) => setDraft((d) => ({ ...d, [id]: e.target.value }))}
            {...(problems[id] ? { error: problems[id] } : {})}
          />
        ))}
      </div>

      {error && (
        <p role="alert" className="font-semibold text-soma-red">
          {error}
        </p>
      )}
      {saved && !error && <p role="status">{saved}</p>}

      <div className="flex flex-wrap items-center gap-x-6">
        <Save type="submit" busy={saving} busyLabel="Saving">
          {submitLabel}
        </Save>
        {onCancel && <WordAction onClick={onCancel}>Cancel</WordAction>}
      </div>
    </form>
  );
}
