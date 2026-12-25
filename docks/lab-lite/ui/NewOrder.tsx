import { SelectField } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import type { LabOrderDetail, LabVisit } from '../api/schemas';
import { errorText, fetchVisits } from './api-client';
import { OrderForm } from './OrderForm';
import { ErrorNote } from './shared';

/** Order from the lab page: the doctor picks one of today's visits. Nothing is preselected. */
export function NewOrder({ onOrdered }: { onOrdered: (order: LabOrderDetail) => void }) {
  const [visits, setVisits] = useState<LabVisit[] | null>(null);
  const [visit, setVisit] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchVisits()
      .then((res) => {
        if (live) setVisits(res.visits);
      })
      .catch((err: unknown) => {
        if (live) setError(errorText(err, "Could not load today's patients."));
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <section aria-label="New lab order" className="flex flex-col gap-4">
      <h2 className="font-soma-head text-soma-h2 font-bold">New order</h2>
      <ErrorNote text={error} />
      {visits?.length === 0 ? (
        <p className="text-soma-muted">No patients have come in today.</p>
      ) : (
        <SelectField label="Patient" value={visit} onChange={(e) => setVisit(e.target.value)}>
          <option value="">Choose from today’s patients</option>
          {visits?.map((v) => (
            <option key={v.encounter_id} value={v.encounter_id}>
              {`${v.token_number}. ${v.patient_name}`}
            </option>
          ))}
        </SelectField>
      )}
      {visit && <OrderForm key={visit} encounterId={visit} onOrdered={onOrdered} />}
    </section>
  );
}
