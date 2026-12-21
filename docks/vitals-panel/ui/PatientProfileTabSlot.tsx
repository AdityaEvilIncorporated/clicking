import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { Activity, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildVitalsSparklines,
  computeBmi,
  formatBpReading,
  UuidParamSchema,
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

function resolvePatientIdFromUrl(): string {
  if (typeof window === 'undefined') return '';
  const match = /^\/patients\/([0-9a-fA-F-]{36})/.exec(window.location.pathname);
  if (!match?.[1]) return '';
  const parsed = UuidParamSchema.safeParse(match[1]);
  return parsed.success ? parsed.data : '';
}

function formatDateIst(iso: string): string {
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

/**
 * Lazy-loaded UI slot for `patient.profile.tab`.
 * Shows longitudinal vitals table, inline SVG sparklines, and quick entry form.
 */
export default function PatientProfileTabSlot(props: DockSlotProps = {}) {
  const propPatientId =
    typeof props.patientId === 'string' && UuidParamSchema.safeParse(props.patientId).success
      ? props.patientId
      : '';
  const fetcher =
    typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;
  const skipInitialFetch = props.skipInitialFetch === true;
  const initialEntries = Array.isArray(props.initialEntries)
    ? (props.initialEntries as VitalsEntryRecord[])
    : undefined;
  const onRecordedProp =
    typeof props.onRecorded === 'function'
      ? (props.onRecorded as (entry: VitalsEntryRecord) => void)
      : undefined;

  const [urlPatientId, setUrlPatientId] = useState<string>(() => resolvePatientIdFromUrl());
  const [fallbackPatients, setFallbackPatients] = useState<ClinicPatientOption[]>([]);
  const [pickedPatientId, setPickedPatientId] = useState<string>('');
  const activePatientId = propPatientId || urlPatientId || pickedPatientId;

  const [entries, setEntries] = useState<VitalsEntryRecord[]>(initialEntries ?? []);
  const [sparklines, setSparklines] = useState<VitalsSparklines>(() =>
    buildVitalsSparklines(initialEntries ?? []),
  );
  const [loading, setLoading] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || propPatientId) return;
    const onPopState = () => setUrlPatientId(resolvePatientIdFromUrl());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [propPatientId]);

  useEffect(() => {
    if (activePatientId || skipInitialFetch) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await fetchClinicPatients(fetcher);
        if (cancelled) return;
        setFallbackPatients(list);
        if (list[0]?.id) setPickedPatientId(list[0].id);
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
        setError('Could not load longitudinal vitals.');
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
      aria-label="Longitudinal vitals panel"
      className="border border-light-outline-variant rounded-lg p-gutter-md bg-light-surface flex flex-col gap-gutter-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-gutter-sm">
        <div className="flex items-center gap-gutter-sm">
          <Activity className="w-4 h-4 text-clinical-teal" aria-hidden="true" />
          <h3 className="font-title text-title-md text-light-on-surface">Longitudinal Vitals</h3>
          {bmi !== null && (
            <span className="px-gutter-xs py-0.5 rounded bg-light-surface-container font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
              {`BMI ${bmi}`}
            </span>
          )}
        </div>

        <div className="flex items-center gap-gutter-xs">
          {!propPatientId && !urlPatientId && fallbackPatients.length > 0 && (
            <select
              aria-label="Select patient for vitals"
              value={pickedPatientId}
              onChange={(e) => setPickedPatientId(e.target.value)}
              className="min-h-[32px] px-gutter-xs rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
            >
              {fallbackPatients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                </option>
              ))}
            </select>
          )}
          {activePatientId && (
            <button
              type="button"
              onClick={() => setShowForm((v) => !v)}
              className="min-h-[32px] px-gutter-sm rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface inline-flex items-center gap-1"
            >
              {showForm ? (
                <>
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  Close
                </>
              ) : (
                <>
                  <Plus className="w-3.5 h-3.5 text-clinical-teal" aria-hidden="true" />
                  Add Vitals
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="font-body text-body-sm text-safety-red">
          {error}
        </p>
      )}

      {showForm && activePatientId && (
        <div className="border border-light-outline-variant rounded-lg p-gutter-sm bg-light-surface-container-low">
          <VitalsEntryForm
            patientId={activePatientId}
            compact
            submitLabel="Save Vitals"
            {...(fetcher ? { fetcher } : {})}
            onRecorded={(res) => {
              const next = [...entries, res.entry];
              setEntries(next);
              setSparklines(buildVitalsSparklines(next));
              setShowForm(false);
              onRecordedProp?.(res.entry);
            }}
          />
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-gutter-sm">
        <VitalsSparklineCard label="Weight" values={sparklines.weight_kg} unit="kg" />
        <VitalsSparklineCard label="Temp" values={sparklines.temp_f} unit="°F" />
        <VitalsSparklineCard label="Systolic BP" values={sparklines.bp_sys} unit="mmHg" />
        <VitalsSparklineCard label="Pulse" values={sparklines.pulse} unit="bpm" />
        <VitalsSparklineCard label="SpO2" values={sparklines.spo2} unit="%" />
      </div>

      {loading ? (
        <p className="font-body text-body-sm text-light-on-surface-variant">Loading vitals…</p>
      ) : newestFirst.length === 0 ? (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          No longitudinal vitals recorded yet.
        </p>
      ) : (
        <div className="overflow-x-auto border border-light-outline-variant rounded-lg">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-light-outline-variant bg-light-surface-container-low font-label text-label-sm text-light-on-surface-variant">
                <th className="py-gutter-xs px-gutter-sm">Date</th>
                <th className="py-gutter-xs px-gutter-sm">BP</th>
                <th className="py-gutter-xs px-gutter-sm">Temp</th>
                <th className="py-gutter-xs px-gutter-sm">Weight</th>
                <th className="py-gutter-xs px-gutter-sm">Pulse</th>
                <th className="py-gutter-xs px-gutter-sm">SpO2</th>
                <th className="py-gutter-xs px-gutter-sm">Ht</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-light-outline-variant font-mono text-body-sm tabular-nums text-light-on-surface">
              {newestFirst.map((row) => (
                <tr key={row.id}>
                  <td className="py-gutter-xs px-gutter-sm font-body text-light-on-surface-variant whitespace-nowrap">
                    {formatDateIst(row.recorded_at)}
                  </td>
                  <td className="py-gutter-xs px-gutter-sm">
                    {formatBpReading(row.bp_sys, row.bp_dia) ?? '—'}
                  </td>
                  <td className="py-gutter-xs px-gutter-sm">
                    {row.temp_f !== null ? `${row.temp_f}°F` : '—'}
                  </td>
                  <td className="py-gutter-xs px-gutter-sm">
                    {row.weight_kg !== null ? `${row.weight_kg} kg` : '—'}
                  </td>
                  <td className="py-gutter-xs px-gutter-sm">
                    {row.pulse !== null ? `${row.pulse}` : '—'}
                  </td>
                  <td className="py-gutter-xs px-gutter-sm">
                    {row.spo2 !== null ? `${row.spo2}%` : '—'}
                  </td>
                  <td className="py-gutter-xs px-gutter-sm">
                    {row.height_cm !== null ? `${row.height_cm} cm` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
