import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { useEffect, useState } from 'react';
import { UuidParamSchema, type LabOrderSummary } from '../api/schemas';
import { errorText, fetchPatientOrders } from './api-client';
import { ErrorNote, formatWhen, STATUS_LABEL } from './shared';

/** `patient.profile.tab`: the lab orders of the patient the page shows. Never picks one itself. */
export default function PatientOrdersSlot(props: DockSlotProps = {}) {
  const patientId = UuidParamSchema.safeParse(props.patientId);
  return patientId.success ? <Orders key={patientId.data} patientId={patientId.data} /> : null;
}

function Orders({ patientId }: { patientId: string }) {
  const [orders, setOrders] = useState<LabOrderSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchPatientOrders(patientId)
      .then((res) => {
        if (live) setOrders(res.orders);
      })
      .catch((err: unknown) => {
        if (live) setError(errorText(err, 'Could not load lab orders.'));
      });
    return () => {
      live = false;
    };
  }, [patientId]);

  return (
    <section
      data-lab-patient-slot=""
      aria-label="Lab orders"
      className="flex flex-col gap-2 font-soma text-soma-md text-soma-ink print:hidden"
    >
      <h3 className="text-soma-h2 font-semibold">Lab</h3>
      <ErrorNote text={error} />
      {orders?.length === 0 && <p className="text-soma-muted">No lab orders yet.</p>}
      <ul>
        {orders?.map((o) => (
          <li key={o.id} className="border-b border-soma-row py-2">
            <a
              href={`/lab-lite?order=${o.id}`}
              className="block font-semibold text-soma-pen underline-offset-4 hover:underline"
            >
              {o.test_names.join(', ')}
            </a>
            <span className="text-soma-muted">
              {`${STATUS_LABEL[o.status]} · ${formatWhen(o.ordered_at)}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
