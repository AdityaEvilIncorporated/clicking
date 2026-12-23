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
      className="flex flex-col gap-gutter-sm"
    >
      <h3 className="font-title text-title-md text-light-on-surface">Lab</h3>
      <ErrorNote text={error} />
      {orders?.length === 0 && (
        <p className="font-body text-body-md text-light-on-surface-variant">No lab orders yet.</p>
      )}
      <ul className="divide-y divide-light-outline-variant">
        {orders?.map((o) => (
          <li key={o.id} className="py-gutter-sm font-body text-body-md">
            <a
              href={`/lab-lite?order=${o.id}`}
              className="text-light-on-surface hover:underline block"
            >
              {o.test_names.join(', ')}
            </a>
            <span className="text-light-on-surface-variant">
              {`${STATUS_LABEL[o.status]} · ${formatWhen(o.ordered_at)}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
