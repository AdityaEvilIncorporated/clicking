import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { Field, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { formatBpReading, UuidParamSchema, type VitalsEntryRecord } from '../api/schemas';
import {
  fetchEncounterVitals,
  fetchPatientVitals,
  recordVitalsEntry,
  type EncounterVitalsResponse,
} from './api-client';

/**
 * Lazy-loaded UI slot for `consult.actions`.
 * Shows quick vitals summary & pediatric weight sync action feeding `@clinic-os/safety`.
 */
export default function ConsultActionsSlot(props: DockSlotProps = {}) {
  const encounterId =
    typeof props.encounterId === 'string' && UuidParamSchema.safeParse(props.encounterId).success
      ? props.encounterId
      : '';
  const propPatientId =
    typeof props.patientId === 'string' && UuidParamSchema.safeParse(props.patientId).success
      ? props.patientId
      : '';
  const fetcher = typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;
  const skipInitialFetch = props.skipInitialFetch === true;
  const initialSummary =
    props.initialSummary && typeof props.initialSummary === 'object'
      ? (props.initialSummary as Partial<EncounterVitalsResponse>)
      : undefined;
  const onWeightSynced =
    typeof props.onWeightSynced === 'function'
      ? (props.onWeightSynced as (weightKg: number, entry: VitalsEntryRecord) => void)
      : undefined;

  const [patientId, setPatientId] = useState<string>(
    propPatientId || initialSummary?.patient_id || '',
  );
  const [ageYears, setAgeYears] = useState<number | null>(initialSummary?.age_years ?? null);
  const [patientWeightKg, setPatientWeightKg] = useState<number | null>(
    initialSummary?.patient_weight_kg ?? null,
  );
  const [latest, setLatest] = useState<VitalsEntryRecord | null>(initialSummary?.latest ?? null);
  const [weightInput, setWeightInput] = useState<string>(
    initialSummary?.patient_weight_kg != null ? String(initialSummary.patient_weight_kg) : '',
  );
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    if (!encounterId && !propPatientId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      if (encounterId) {
        const res = await fetchEncounterVitals(encounterId, fetcher);
        setPatientId(res.patient_id);
        setAgeYears(res.age_years);
        setPatientWeightKg(res.patient_weight_kg);
        setLatest(res.latest);
        if (res.patient_weight_kg !== null) setWeightInput(String(res.patient_weight_kg));
      } else if (propPatientId) {
        const res = await fetchPatientVitals(propPatientId, fetcher);
        setPatientId(res.patient_id);
        setAgeYears(res.age_years);
        setPatientWeightKg(res.patient_weight_kg);
        setLatest(res.latest);
        if (res.patient_weight_kg !== null) setWeightInput(String(res.patient_weight_kg));
      }
    } catch {
      setErrorMsg('Could not load vitals summary.');
    } finally {
      setLoading(false);
    }
  }, [encounterId, fetcher, propPatientId]);

  useEffect(() => {
    if (initialSummary || skipInitialFetch) return;
    void loadSummary();
  }, [initialSummary, loadSummary, skipInitialFetch]);

  const handleWeightSync = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);

    if (!patientId) {
      setErrorMsg('Patient context not ready.');
      return;
    }
    const weightKg = Number(weightInput.trim());
    if (!Number.isFinite(weightKg) || weightKg <= 0 || weightKg > 400) {
      setErrorMsg('Enter a valid weight (0.1–400 kg).');
      return;
    }

    setSyncing(true);
    try {
      const res = await recordVitalsEntry(
        {
          patient_id: patientId,
          ...(encounterId ? { encounter_id: encounterId } : {}),
          weight_kg: weightKg,
        },
        fetcher,
      );
      setPatientWeightKg(weightKg);
      setLatest(res.entry);
      setStatusMsg(`Weight synced (${weightKg} kg)`);
      onWeightSynced?.(weightKg, res.entry);
    } catch {
      setErrorMsg('Could not sync weight.');
    } finally {
      setSyncing(false);
    }
  };

  const summaryBits: string[] = [];
  if (latest) {
    const bp = formatBpReading(latest.bp_sys, latest.bp_dia);
    if (bp) summaryBits.push(`BP ${bp}`);
    if (latest.temp_f !== null) summaryBits.push(`${latest.temp_f}°F`);
    if (latest.pulse !== null) summaryBits.push(`${latest.pulse} bpm`);
    if (latest.spo2 !== null) summaryBits.push(`SpO2 ${latest.spo2}%`);
  }
  const effectiveWeight = latest?.weight_kg ?? patientWeightKg;
  if (effectiveWeight !== null) summaryBits.push(`${effectiveWeight} kg`);

  const needsPediatricWeight = ageYears !== null && ageYears < 18 && effectiveWeight === null;

  return (
    <div data-vitals-consult-slot="" className="font-soma text-soma-md text-soma-ink">
      <h3 className="font-soma-head text-soma-h2">Vitals Summary</h3>
      <p className="tabular-nums">
        {loading
          ? 'Loading vitals'
          : summaryBits.length > 0
            ? summaryBits.join(' · ')
            : 'No vitals recorded'}
      </p>
      {needsPediatricWeight && (
        <p className="font-semibold text-soma-amber">Pediatric weight needed</p>
      )}

      <form onSubmit={(e) => void handleWeightSync(e)} className="flex items-end gap-x-6">
        <Field
          label="Weight (kg)"
          className="w-32"
          type="number"
          step="0.1"
          min={0.1}
          max={400}
          value={weightInput}
          onChange={(e) => setWeightInput(e.target.value)}
        />
        <WordAction type="submit" busy={syncing} busyLabel="Saving" disabled={!patientId}>
          Sync Weight
        </WordAction>
      </form>

      {errorMsg && (
        <p role="alert" className="font-semibold text-soma-red">
          {errorMsg}
        </p>
      )}
      {statusMsg && !errorMsg && <p role="status">{statusMsg}</p>}
    </div>
  );
}
