import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { MessageLine, SelectField, SkeletonRows, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildVitalsSparklines,
  computeBmi,
  UuidParamSchema,
  type VitalsEntryRecord,
  type VitalsSparklines,
} from '../api/schemas';
import { fetchClinicPatients, fetchPatientVitals, type ClinicPatientOption } from './api-client';
import { ReadingList } from './ReadingList';
import { VitalsTrends } from './Trends';
import { VitalsEntryForm } from './VitalsEntryForm';

/**
 * `patient.profile.tab`: the patient's vitals over time, and the fields to add new ones.
 */
export default function PatientProfileTabSlot(props: DockSlotProps = {}) {
  const propPatientId =
    typeof props.patientId === 'string' && UuidParamSchema.safeParse(props.patientId).success
      ? props.patientId
      : '';
  const fetcher = typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;
  const skipInitialFetch = props.skipInitialFetch === true;
  const initialEntries = Array.isArray(props.initialEntries)
    ? (props.initialEntries as VitalsEntryRecord[])
    : undefined;
  const onRecordedProp =
    typeof props.onRecorded === 'function'
      ? (props.onRecorded as (entry: VitalsEntryRecord) => void)
      : undefined;

  const [fallbackPatients, setFallbackPatients] = useState<ClinicPatientOption[]>([]);
  const [pickedPatientId, setPickedPatientId] = useState<string>('');
  const activePatientId = propPatientId || pickedPatientId;

  const [entries, setEntries] = useState<VitalsEntryRecord[]>(initialEntries ?? []);
  const [sparklines, setSparklines] = useState<VitalsSparklines>(() =>
    buildVitalsSparklines(initialEntries ?? []),
  );
  const [loading, setLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (activePatientId || skipInitialFetch) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await fetchClinicPatients(fetcher);
        if (cancelled) return;
        setFallbackPatients(list);
      } catch {
        // Silent in slot if directory cannot load.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activePatientId, fetcher, skipInitialFetch]);

  const loadVitals = useCallback(
    async (id: string) => {
      if (!id) return;
      setLoading(true);
      setError(null);
      try {
        const res = await fetchPatientVitals(id, fetcher);
        setEntries(res.entries);
        setSparklines(res.sparklines);
      } catch {
        setError('The vitals did not load.');
      } finally {
        setLoading(false);
      }
    },
    [fetcher],
  );

  useEffect(() => {
    if (initialEntries !== undefined || skipInitialFetch || !activePatientId) return;
    void loadVitals(activePatientId);
  }, [activePatientId, initialEntries, loadVitals, skipInitialFetch]);

  const newestFirst = useMemo(() => [...entries].reverse(), [entries]);
  const latest = newestFirst[0] ?? null;
  const bmi = computeBmi(latest?.weight_kg ?? null, latest?.height_cm ?? null);

  return (
    <section
      data-vitals-patient-tab-slot=""
      aria-label="Vitals over time"
      className="flex min-w-0 flex-col gap-2 font-soma text-soma-md text-soma-ink print:hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6">
        <h3 className="text-soma-h2 font-semibold">Vitals over time</h3>
        {activePatientId && !showForm && (
          <WordAction onClick={() => setShowForm(true)}>Add vitals</WordAction>
        )}
      </div>

      {!propPatientId && fallbackPatients.length > 0 && (
        <SelectField
          label="Patient"
          value={pickedPatientId}
          onChange={(e) => setPickedPatientId(e.target.value)}
        >
          <option value="" disabled>
            Select patient
          </option>
          {fallbackPatients.map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name}
            </option>
          ))}
        </SelectField>
      )}

      {error && (
        <MessageLine tone="danger" lead={error}>
          <WordAction onClick={() => void loadVitals(activePatientId)}>Try again</WordAction>
        </MessageLine>
      )}

      {showForm && activePatientId && (
        <VitalsEntryForm
          key={activePatientId}
          patientId={activePatientId}
          onCancel={() => setShowForm(false)}
          {...(fetcher ? { fetcher } : {})}
          onRecorded={(res) => {
            const next = [...entries, res.entry];
            setEntries(next);
            setSparklines(buildVitalsSparklines(next));
            setShowForm(false);
            onRecordedProp?.(res.entry);
          }}
        />
      )}

      {loading ? (
        <SkeletonRows rows={2} label="Loading vitals" />
      ) : newestFirst.length === 0 ? (
        !error && <p className="text-soma-muted">No vitals recorded yet.</p>
      ) : (
        <>
          <VitalsTrends series={sparklines} />
          {bmi !== null && <p className="tabular-nums">{`BMI ${bmi}`}</p>}
          <h4 className="pt-1 font-semibold">Readings</h4>
          <ReadingList entries={newestFirst} />
        </>
      )}
    </section>
  );
}
