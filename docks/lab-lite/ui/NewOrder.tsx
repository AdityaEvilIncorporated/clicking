import { useEffect, useState } from 'react';
import type { LabOrderDetail, LabVisit } from '../api/schemas';
import { errorText, fetchVisits } from './api-client';
import { OrderForm } from './OrderForm';
import { ErrorNote, FIELD } from './shared';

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
    <section aria-label="New lab order" className="flex flex-col gap-gutter-xl">
      <h2 className="font-headline text-headline-md text-light-on-surface">New order</h2>
      <ErrorNote text={error} />
      {visits?.length === 0 ? (
        <p className="text-body-md text-light-on-surface-variant">
          No patients have come in today.
        </p>
      ) : (
        <label className="flex flex-col font-label text-label-sm text-light-on-surface-variant">
          Patient
          <select value={visit} onChange={(e) => setVisit(e.target.value)} className={FIELD}>
            <option value="">Choose from today’s patients</option>
            {visits?.map((v) => (
              <option key={v.encounter_id} value={v.encounter_id}>
                {`${v.token_number}. ${v.patient_name}`}
              </option>
            ))}
          </select>
        </label>
      )}
      {visit && <OrderForm key={visit} encounterId={visit} onOrdered={onOrdered} />}
    </section>
  );
}
