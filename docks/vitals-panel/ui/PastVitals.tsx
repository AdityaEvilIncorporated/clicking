import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { MessageLine, PAGE_ROWS, SkeletonRows, useShowMore, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useState } from 'react';
import { formatBpReading, UuidParamSchema, type VitalsEntryRecord } from '../api/schemas';
import { fetchPatientVitals } from './api-client';

const WHEN = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

/** "BP 120/80, Pulse 76, ...": only what was measured. */
function readings(v: VitalsEntryRecord): string {
  const bp = formatBpReading(v.bp_sys, v.bp_dia);
  return [
    bp && `BP ${bp}`,
    v.pulse !== null && `Pulse ${v.pulse}`,
    v.temp_f !== null && `Temperature ${v.temp_f}°F`,
    v.spo2 !== null && `SpO2 ${v.spo2}%`,
    v.weight_kg !== null && `Weight ${v.weight_kg} kg`,
    v.height_cm !== null && `Height ${v.height_cm} cm`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** Vitals recorded before the feature was switched off. Read-only. */
export default function PastVitals(props: DockSlotProps = {}) {
  const patientId = UuidParamSchema.safeParse(props.patientId);
  return patientId.success ? <Entries key={patientId.data} patientId={patientId.data} /> : null;
}

function Entries({ patientId }: { patientId: string }) {
  const [entries, setEntries] = useState<VitalsEntryRecord[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { shown, hasMore, showMore } = useShowMore(entries ?? []);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setEntries((await fetchPatientVitals(patientId)).entries.reverse());
    } catch {
      setFailed(true);
    }
  }, [patientId]);
  useEffect(() => void load(), [load]);

  return (
    <section aria-label="Past vitals" className="flex flex-col gap-1 tabular-nums">
      <h3 className="text-soma-h2 font-semibold">Vitals</h3>
      {failed ? (
        <MessageLine tone="danger" lead="Past vitals could not be loaded.">
          <WordAction onClick={() => void load()}>Try again</WordAction>
        </MessageLine>
      ) : !entries ? (
        <SkeletonRows rows={2} label="Loading past vitals" />
      ) : entries.length === 0 ? (
        <p className="text-soma-muted">No vitals were recorded.</p>
      ) : (
        <ul>
          {shown.map((v) => (
            <li key={v.id} className="border-b border-soma-row py-2">
              {readings(v)}
              <span className="block text-soma-sm text-soma-muted">
                {WHEN.format(new Date(v.recorded_at))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
    </section>
  );
}
