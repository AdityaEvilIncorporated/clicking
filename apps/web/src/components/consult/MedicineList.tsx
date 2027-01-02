import type { SafetyAlert } from '@clinic-os/safety';
import { CHECK_NAMES } from '@clinic-os/schemas';
import { useRef, useState } from 'react';
import { findReviewForMed } from '../../consult/medicines';
import type { ConsultDraft } from '../../consult/useConsultDraft';
import { safetyAlertKey } from '../../lib/consult-api';
import { AddMedicine } from './AddMedicine';
import { MedicineAlert } from './MedicineAlerts';
import { MedicineRow } from './MedicineRow';

/** The medicines of this visit, each with its own warnings, and the field that adds one more. */
export function MedicineList({ draft }: { draft: ConsultDraft }) {
  const meds = draft.rx.medications;
  // Rows are numbered, so after a removal every row starts fresh: an open editor or an answered
  // question must not move to the medicine that takes the number.
  const [removals, setRemovals] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const remove = (index: number) => {
    draft.removeMedicine(index);
    setRemovals((n) => n + 1);
    heading.current?.focus();
  };

  /** A warning about several medicines is shown once, at the first of them. */
  const anchor = (a: SafetyAlert) => {
    const first = a.indexes[0];
    return first !== undefined && first >= 0 && first < meds.length ? first : null;
  };
  // Named in the visit but not taken as an order. Shown, so a wrong guess can't hide a medicine.
  const mentioned = [
    ...new Set(
      (draft.aiDraft?.rx.prior_meds_mentioned_not_prescribed ?? [])
        .map((m) => m.name.trim())
        .filter((name) => name !== ''),
    ),
  ];
  const general = draft.alerts.filter((a) => anchor(a) === null);

  return (
    <section aria-label="Medications" className="flex flex-col">
      <h2 ref={heading} tabIndex={-1} className="font-soma-head text-soma-h2 focus:outline-none">
        Medicines
      </h2>
      {draft.checksOff.length > 0 && (
        <div data-checks-off className="my-2 bg-soma-wash px-4 py-2">
          <p className="font-semibold text-soma-amber">
            Switched off for this clinic. Please check these yourself:
          </p>
          <ul>
            {draft.checksOff.map((check) => (
              <li key={check}>{CHECK_NAMES[check]}</li>
            ))}
          </ul>
        </div>
      )}
      {meds.length > 0 && (
        <ol>
          {meds.map((med, i) => (
            <MedicineRow
              key={`${draft.draftSerial}-${removals}-${i}`}
              med={med}
              index={i}
              review={findReviewForMed(draft.aiDraft, med, i)}
              alerts={draft.alerts.filter((a) => anchor(a) === i)}
              draft={draft}
              onRemove={remove}
            />
          ))}
        </ol>
      )}
      {general.map((alert) => (
        <MedicineAlert
          key={safetyAlertKey(alert)}
          alert={alert}
          medications={meds}
          reason={draft.reasons[safetyAlertKey(alert)]}
          onReason={draft.setReason}
          onClear={draft.clearReason}
          onRemove={remove}
        />
      ))}
      {mentioned.length > 0 && (
        <p className="pt-3 text-soma-muted">
          {`Mentioned, not added: ${mentioned.join(', ')}. Add a medicine below if you prescribed it.`}
        </p>
      )}
      <div className="pt-3">
        <AddMedicine onAdd={(med) => draft.changeMedicines([...meds, med])} />
      </div>
    </section>
  );
}
