import { Area, MessageLine, SelectField, SkeletonRows, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildVitalsSparklines,
  computeBmi,
  type VitalsEntryRecord,
  type VitalsSparklines,
} from '../api/schemas';
import { fetchClinicPatients, fetchPatientVitals, type ClinicPatientOption } from './api-client';
import { ReadingList } from './ReadingList';
import { VitalsTrends } from './Trends';
import { VitalsEntryForm } from './VitalsEntryForm';

export interface VitalsPanelPageProps {
  initialPatients?: ClinicPatientOption[];
  initialPatientId?: string | null;
  initialEntries?: VitalsEntryRecord[];
  initialWeightKg?: number | null;
  skipInitialFetch?: boolean;
  fetcher?: typeof fetch;
}

export function VitalsPanelPage({
  initialPatients,
  initialPatientId = null,
  initialEntries,
  initialWeightKg = null,
  skipInitialFetch = false,
  fetcher,
}: VitalsPanelPageProps = {}) {
  const [patients, setPatients] = useState<ClinicPatientOption[]>(initialPatients ?? []);
  const [selectedPatientId, setSelectedPatientId] = useState<string>(
    initialPatientId ?? initialPatients?.[0]?.id ?? '',
  );
  const [entries, setEntries] = useState<VitalsEntryRecord[]>(initialEntries ?? []);
  const [patientWeightKg, setPatientWeightKg] = useState<number | null>(initialWeightKg);
  const [sparklines, setSparklines] = useState<VitalsSparklines>(() =>
    buildVitalsSparklines(initialEntries ?? []),
  );
  const [loadingPatients, setLoadingPatients] = useState(!initialPatients && !skipInitialFetch);
  const [loadingEntries, setLoadingEntries] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialPatients || skipInitialFetch) return;
    let cancelled = false;
    void (async () => {
      setLoadingPatients(true);
      try {
        const list = await fetchClinicPatients(fetcher);
        if (cancelled) return;
        setPatients(list);
        setSelectedPatientId((prev) => prev || list[0]?.id || '');
      } catch {
        if (!cancelled) setError('The patients did not load.');
      } finally {
        if (!cancelled) setLoadingPatients(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetcher, initialPatients, skipInitialFetch]);

  const loadPatientVitals = useCallback(
    async (patientId: string) => {
      if (!patientId) return;
      setLoadingEntries(true);
      setError(null);
      try {
        const res = await fetchPatientVitals(patientId, fetcher);
        setEntries(res.entries);
        setPatientWeightKg(res.patient_weight_kg);
        setSparklines(res.sparklines);
      } catch {
        setError('The vitals did not load.');
      } finally {
        setLoadingEntries(false);
      }
    },
    [fetcher],
  );

  useEffect(() => {
    if (initialEntries !== undefined || skipInitialFetch || !selectedPatientId) return;
    void loadPatientVitals(selectedPatientId);
  }, [initialEntries, loadPatientVitals, selectedPatientId, skipInitialFetch]);

  const newestFirst = useMemo(() => [...entries].reverse(), [entries]);
  const latest = newestFirst[0] ?? null;
  const bmi = computeBmi(latest?.weight_kg ?? patientWeightKg, latest?.height_cm ?? null);

  return (
    <section
      data-dock-page="vitals-panel"
      className="flex min-w-0 flex-1 flex-col font-soma text-soma-md text-soma-ink lg:flex-row"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-4 p-5">
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <h1 className="mr-auto font-soma-head text-soma-title">Vitals</h1>
          <SelectField
            label="Patient"
            value={selectedPatientId}
            disabled={loadingPatients}
            onChange={(e) => setSelectedPatientId(e.target.value)}
            className="w-full sm:w-64"
          >
            {patients.length === 0 ? (
              <option value="">No patients yet</option>
            ) : (
              patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                  {p.age_years !== null ? `, ${p.age_years}` : ''}
                </option>
              ))
            )}
          </SelectField>
          {selectedPatientId && (
            <WordAction
              onClick={() => void loadPatientVitals(selectedPatientId)}
              disabled={loadingEntries}
            >
              Refresh
            </WordAction>
          )}
        </div>

        {error && <MessageLine tone="danger" lead={error} />}

        {loadingPatients || loadingEntries ? (
          <SkeletonRows rows={4} label="Loading vitals" />
        ) : !selectedPatientId ? (
          <p className="text-soma-muted">Add a patient first, then record their vitals here.</p>
        ) : newestFirst.length === 0 ? (
          <p className="text-soma-muted">No vitals recorded yet for this patient.</p>
        ) : (
          <>
            <div className="max-w-xl">
              <VitalsTrends series={sparklines} />
              <p className="pt-2 tabular-nums">
                {[
                  patientWeightKg !== null && `Current weight ${patientWeightKg} kg`,
                  bmi !== null && `BMI ${bmi}`,
                ]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            </div>
            <h2 className="text-soma-h2 font-semibold">{`Readings (${entries.length})`}</h2>
            <ReadingList entries={newestFirst} />
          </>
        )}
      </div>

      {selectedPatientId && (
        <Area aria-label="Add vitals" className="lg:w-[360px] lg:shrink-0">
          <h2 className="pb-2 text-soma-h2 font-semibold">Add vitals</h2>
          <VitalsEntryForm
            key={selectedPatientId}
            main
            patientId={selectedPatientId}
            {...(fetcher ? { fetcher } : {})}
            onRecorded={(res) => {
              const next = [...entries, res.entry];
              setEntries(next);
              setSparklines(buildVitalsSparklines(next));
              if (res.entry.weight_kg !== null) setPatientWeightKg(res.entry.weight_kg);
            }}
          />
        </Area>
      )}
    </section>
  );
}

export default VitalsPanelPage;
