import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { MessageLine, SkeletonRows, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useState } from 'react';
import { UuidParamSchema, type VitalsEntryRecord } from '../api/schemas';
import { fetchPatientVitals } from './api-client';
import { ReadingList } from './ReadingList';

/** Vitals recorded before the feature was switched off. Read-only. */
export default function PastVitals(props: DockSlotProps = {}) {
  const patientId = UuidParamSchema.safeParse(props.patientId);
  return patientId.success ? <Entries key={patientId.data} patientId={patientId.data} /> : null;
}

function Entries({ patientId }: { patientId: string }) {
  const [entries, setEntries] = useState<VitalsEntryRecord[] | null>(null);
  const [failed, setFailed] = useState(false);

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
        <ReadingList entries={entries} />
      )}
    </section>
  );
}
