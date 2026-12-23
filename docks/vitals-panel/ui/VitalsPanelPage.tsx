import { Activity, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildVitalsSparklines,
  computeBmi,
  formatBpReading,
  type VitalsEntryRecord,
  type VitalsSparklines,
} from '../api/schemas';
import {
  fetchClinicPatients,
  fetchPatientVitals,
  type ClinicPatientOption,
} from './api-client';
import { VitalsSparklineCard } from './Sparkline';
import { VitalsEntryForm } from './VitalsEntryForm';

export interface VitalsPanelPageProps {
  initialPatients?: ClinicPatientOption[];
  initialPatientId?: string | null;
  initialEntries?: VitalsEntryRecord[];
  initialWeightKg?: number | null;
  skipInitialFetch?: boolean;
  fetcher?: typeof fetch;
}

function formatDateTimeIst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(d);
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
  const [loadingPatients, setLoadingPatients] = useState(
    !initialPatients && !skipInitialFetch,
  );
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
        if (!cancelled) setError('Unable to load clinic patients');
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
        setError('Unable to load patient vitals');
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
      className="max-w-6xl mx-auto p-gutter-xl flex flex-col gap-gutter-lg"
    >
      <header className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant pb-gutter-md">
        <div className="flex items-center gap-gutter-sm">
          <div className="w-10 h-10 rounded-lg bg-light-primary-container text-light-on-primary-container flex items-center justify-center">
            <Activity className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="font-headline text-headline-lg text-light-on-surface">Vitals Panel</h1>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Longitudinal vitals capture, SVG trend sparklines, and pediatric weight sync.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-gutter-sm">
          <label className="flex items-center gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant">Patient</span>
            <select
              aria-label="Select patient"
              value={selectedPatientId}
              disabled={loadingPatients}
              onChange={(e) => setSelectedPatientId(e.target.value)}
              className="min-h-[38px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface"
            >
              {patients.length === 0 ? (
                <option value="">No patients available</option>
              ) : (
                patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name}
                    {p.age_years !== null ? ` (${p.age_years}y)` : ''}
                  </option>
                ))
              )}
            </select>
          </label>
          {selectedPatientId && (
            <button
              type="button"
              onClick={() => void loadPatientVitals(selectedPatientId)}
              disabled={loadingEntries}
              className="min-h-[38px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Refresh
            </button>
          )}
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-lg bg-safety-red-bg text-on-safety-red-bg px-gutter-md py-gutter-sm font-body text-body-sm"
        >
          {error}
        </div>
      )}

      {selectedPatientId ? (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
            <div className="lg:col-span-5 rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg flex flex-col gap-gutter-md">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-title text-title-md text-light-on-surface">Record Vitals</h2>
                {bmi !== null && (
                  <span className="px-gutter-sm py-0.5 rounded-full bg-light-surface-container font-mono text-mono-sm text-light-on-surface tabular-nums">
                    {`BMI ${bmi}`}
                  </span>
                )}
              </div>
              <VitalsEntryForm
                key={selectedPatientId}
                patientId={selectedPatientId}
                {...(fetcher ? { fetcher } : {})}
                onRecorded={(res) => {
                  const next = [...entries, res.entry];
                  setEntries(next);
                  setSparklines(buildVitalsSparklines(next));
                  if (res.entry.weight_kg !== null) {
                    setPatientWeightKg(res.entry.weight_kg);
                  }
                }}
              />
            </div>

            <div className="lg:col-span-7 flex flex-col gap-gutter-md">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-gutter-sm">
                <VitalsSparklineCard label="Weight" values={sparklines.weight_kg} unit="kg" />
                <VitalsSparklineCard label="Temperature" values={sparklines.temp_f} unit="°F" />
                <VitalsSparklineCard label="Systolic BP" values={sparklines.bp_sys} unit="mmHg" />
                <VitalsSparklineCard label="Pulse" values={sparklines.pulse} unit="bpm" />
                <VitalsSparklineCard label="SpO2" values={sparklines.spo2} unit="%" />
              </div>

              <div className="rounded-xl border border-light-outline-variant bg-light-surface overflow-hidden">
                <div className="px-gutter-lg py-gutter-md border-b border-light-outline-variant flex items-center justify-between">
                  <h2 className="font-title text-title-md text-light-on-surface">
                    {`Longitudinal Vitals (${entries.length})`}
                  </h2>
                  {patientWeightKg !== null && (
                    <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                      {`Current weight: ${patientWeightKg} kg`}
                    </span>
                  )}
                </div>

                {loadingEntries ? (
                  <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                    Loading vitals…
                  </p>
                ) : newestFirst.length === 0 ? (
                  <p className="p-gutter-lg font-body text-body-sm text-light-on-surface-variant">
                    No vitals recorded yet for this patient.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                          <th className="py-gutter-sm px-gutter-md">Recorded</th>
                          <th className="py-gutter-sm px-gutter-md">BP</th>
                          <th className="py-gutter-sm px-gutter-md">Temp</th>
                          <th className="py-gutter-sm px-gutter-md">Weight</th>
                          <th className="py-gutter-sm px-gutter-md">Pulse</th>
                          <th className="py-gutter-sm px-gutter-md">SpO2</th>
                          <th className="py-gutter-sm px-gutter-md">Height</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-light-outline-variant font-mono text-body-sm tabular-nums text-light-on-surface">
                        {newestFirst.map((row) => (
                          <tr key={row.id} className="hover:bg-light-surface-container-low">
                            <td className="py-gutter-sm px-gutter-md font-body text-light-on-surface-variant whitespace-nowrap">
                              {formatDateTimeIst(row.recorded_at)}
                            </td>
                            <td className="py-gutter-sm px-gutter-md">
                              {formatBpReading(row.bp_sys, row.bp_dia) ?? '—'}
                            </td>
                            <td className="py-gutter-sm px-gutter-md">
                              {row.temp_f !== null ? `${row.temp_f}°F` : '—'}
                            </td>
                            <td className="py-gutter-sm px-gutter-md">
                              {row.weight_kg !== null ? `${row.weight_kg} kg` : '—'}
                            </td>
                            <td className="py-gutter-sm px-gutter-md">
                              {row.pulse !== null ? `${row.pulse} bpm` : '—'}
                            </td>
                            <td className="py-gutter-sm px-gutter-md">
                              {row.spo2 !== null ? `${row.spo2}%` : '—'}
                            </td>
                            <td className="py-gutter-sm px-gutter-md">
                              {row.height_cm !== null ? `${row.height_cm} cm` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant">
          {loadingPatients
            ? 'Loading patients…'
            : 'Select or create a patient in the directory to record longitudinal vitals.'}
        </div>
      )}
    </section>
  );
}

export default VitalsPanelPage;
