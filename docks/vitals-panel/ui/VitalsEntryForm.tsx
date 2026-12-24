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
  compact?: boolean;
  submitLabel?: string;
  fetcher?: typeof fetch;
  onRecorded?: (result: {
    entry: VitalsEntryRecord;
    synced_patient_weight: boolean;
    synced_encounter_vitals: boolean;
  }) => void;
}

function parseOptionalInt(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number.parseInt(s, 10);
  return Number.isInteger(n) ? n : Number.NaN;
}

function parseOptionalFloat(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : Number.NaN;
}

export function VitalsEntryForm({
  patientId,
  encounterId = null,
  compact = false,
  submitLabel = 'Record Vitals',
  fetcher,
  onRecorded,
}: VitalsEntryFormProps) {
  const [bpSys, setBpSys] = useState('');
  const [bpDia, setBpDia] = useState('');
  const [tempF, setTempF] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [pulse, setPulse] = useState('');
  const [spo2, setSpo2] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMsg(null);

    const payload: RecordVitalsInput = {
      patient_id: patientId,
      ...(encounterId ? { encounter_id: encounterId } : {}),
      bp_sys: parseOptionalInt(bpSys),
      bp_dia: parseOptionalInt(bpDia),
      temp_f: parseOptionalFloat(tempF),
      weight_kg: parseOptionalFloat(weightKg),
      pulse: parseOptionalInt(pulse),
      spo2: parseOptionalInt(spo2),
      height_cm: parseOptionalFloat(heightCm),
    };

    const parsed = RecordVitalsInputSchema.safeParse(payload);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check vitals values');
      return;
    }

    setSaving(true);
    try {
      const res = await recordVitalsEntry(parsed.data, fetcher);
      setBpSys('');
      setBpDia('');
      setTempF('');
      setWeightKg('');
      setPulse('');
      setSpo2('');
      setHeightCm('');
      setSavedMsg(
        res.synced_encounter_vitals
          ? 'Vitals saved. The doctor sees them in this visit.'
          : 'Vitals saved to the patient’s history. They have no open visit now.',
      );
      onRecorded?.(res);
    } catch (err) {
      if (err instanceof VitalsApiError) {
        setError(
          err.code === 'patient_not_found'
            ? 'Selected patient not found in clinic'
            : 'Unable to record vitals',
        );
      } else {
        setError('Unable to record vitals');
      }
    } finally {
      setSaving(false);
    }
  };

  const gridClass = compact
    ? 'grid grid-cols-2 sm:grid-cols-4 gap-gutter-xs'
    : 'grid grid-cols-2 sm:grid-cols-4 gap-gutter-sm';

  const inputClass = compact
    ? 'min-h-[34px] px-gutter-xs rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm tabular-nums'
    : 'min-h-[38px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm tabular-nums';

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-gutter-sm">
      <div className={gridClass}>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-light-on-surface-variant">BP Sys</span>
          <input
            type="number"
            inputMode="numeric"
            min={40}
            max={300}
            placeholder="120"
            aria-label="BP systolic"
            value={bpSys}
            onChange={(e) => setBpSys(e.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-light-on-surface-variant">BP Dia</span>
          <input
            type="number"
            inputMode="numeric"
            min={20}
            max={200}
            placeholder="80"
            aria-label="BP diastolic"
            value={bpDia}
            onChange={(e) => setBpDia(e.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-light-on-surface-variant">Temp (°F)</span>
          <input
            type="number"
            step="0.1"
            min={85}
            max={115}
            placeholder="98.6"
            aria-label="Temperature F"
            value={tempF}
            onChange={(e) => setTempF(e.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Weight (kg)
          </span>
          <input
            type="number"
            step="0.1"
            min={0.1}
            max={400}
            placeholder="62.0"
            aria-label="Weight kg"
            value={weightKg}
            onChange={(e) => setWeightKg(e.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Pulse (bpm)
          </span>
          <input
            type="number"
            inputMode="numeric"
            min={20}
            max={260}
            placeholder="76"
            aria-label="Pulse bpm"
            value={pulse}
            onChange={(e) => setPulse(e.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-light-on-surface-variant">SpO2 (%)</span>
          <input
            type="number"
            inputMode="numeric"
            min={40}
            max={100}
            placeholder="98"
            aria-label="SpO2 percent"
            value={spo2}
            onChange={(e) => setSpo2(e.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-light-on-surface-variant">
            Height (cm)
          </span>
          <input
            type="number"
            step="0.1"
            min={1}
            max={250}
            placeholder="168"
            aria-label="Height cm"
            value={heightCm}
            onChange={(e) => setHeightCm(e.target.value)}
            className={inputClass}
          />
        </label>
      </div>

      {error && (
        <p role="alert" className="font-body text-body-sm text-safety-red">
          {error}
        </p>
      )}
      {savedMsg && !error && (
        <p role="status" className="font-body text-body-sm text-clinical-teal">
          {savedMsg}
        </p>
      )}

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="min-h-[36px] px-gutter-md rounded-lg bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-sm disabled:opacity-50 transition-colors duration-state-change"
        >
          {saving ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
