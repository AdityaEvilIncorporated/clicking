import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { HeartPulse } from 'lucide-react';
import { useEffect, useState } from 'react';
import { UuidParamSchema, type VitalsEntryRecord } from '../api/schemas';
import { fetchClinicPatients, type ClinicPatientOption } from './api-client';
import { VitalsEntryForm } from './VitalsEntryForm';

/**
 * Lazy-loaded UI slot for `reception.side-panel`.
 * Compact front-desk vitals triage entry widget.
 */
export default function ReceptionSidePanelSlot(props: DockSlotProps = {}) {
  const propPatientId =
    typeof props.patientId === 'string' && UuidParamSchema.safeParse(props.patientId).success
      ? props.patientId
      : '';
  const propEncounterId =
    typeof props.encounterId === 'string' && UuidParamSchema.safeParse(props.encounterId).success
      ? props.encounterId
      : null;
  const fetcher =
    typeof props.fetcher === 'function' ? (props.fetcher as typeof fetch) : undefined;
  const skipInitialFetch = props.skipInitialFetch === true;
  const initialPatients = Array.isArray(props.initialPatients)
    ? (props.initialPatients as ClinicPatientOption[])
    : undefined;
  const onRecordedProp =
    typeof props.onRecorded === 'function'
      ? (props.onRecorded as (entry: VitalsEntryRecord) => void)
      : undefined;

  const [patients, setPatients] = useState<ClinicPatientOption[]>(initialPatients ?? []);
  const [selectedPatientId, setSelectedPatientId] = useState<string>(
    propPatientId,
  );

  useEffect(() => {
    if (propPatientId) {
      setSelectedPatientId(propPatientId);
      return;
    }
    if (initialPatients || skipInitialFetch) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await fetchClinicPatients(fetcher);
        if (cancelled) return;
        setPatients(list);
      } catch {
        // Keep silent if directory unavailable in isolated render.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetcher, initialPatients, propPatientId, skipInitialFetch]);

  return (
    <div
      data-vitals-reception-slot=""
      className="mt-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface-container-low p-gutter-sm flex flex-col gap-gutter-sm"
    >
      <div className="flex items-center justify-between gap-gutter-xs">
        <span className="font-label text-label-sm text-light-on-surface inline-flex items-center gap-1.5">
          <HeartPulse className="w-3.5 h-3.5 text-clinical-teal" aria-hidden="true" />
          Front-Desk Vitals Triage
        </span>
      </div>

      {!propPatientId && patients.length > 0 && (
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-light-on-surface-variant">Patient</span>
          <select
            aria-label="Triage patient"
            value={selectedPatientId}
            onChange={(e) => setSelectedPatientId(e.target.value)}
            className="min-h-[34px] px-gutter-xs rounded border border-light-outline-variant bg-light-surface font-body text-body-sm"
          >
            <option value="" disabled>
              Select patient
            </option>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
          </select>
        </label>
      )}

      {selectedPatientId ? (
        <VitalsEntryForm
          key={selectedPatientId}
          patientId={selectedPatientId}
          encounterId={propEncounterId}
          compact
          submitLabel="Save Triage Vitals"
          {...(fetcher ? { fetcher } : {})}
          onRecorded={(res) => {
            onRecordedProp?.(res.entry);
          }}
        />
      ) : (
        <p className="font-body text-body-sm text-light-on-surface-variant">
          Select a patient to record triage vitals.
        </p>
      )}
    </div>
  );
}
