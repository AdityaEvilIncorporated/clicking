import type { SafetyAlert } from '@clinic-os/safety';
import type { RxDraftDrug } from '@clinic-os/schemas';
import type { MedReview } from '@clinic-os/scribe';
import { Field, WordAction } from '@clinic-os/ui';
import { useRef, useState } from 'react';
import { contentUnknown, medicineName } from '../../consult/medicines';
import type { ConsultDraft } from '../../consult/useConsultDraft';
import { safetyAlertKey } from '../../lib/consult-api';
import { DoseFields } from './DoseFields';
import { MedicineAlert } from './MedicineAlerts';

const row = 'flex flex-wrap items-center gap-x-6';

export interface MedicineRowProps {
  med: RxDraftDrug;
  index: number;
  review: MedReview | null;
  alerts: readonly SafetyAlert[];
  draft: ConsultDraft;
  onRemove: (index: number) => void;
}

/** One medicine: its name and salt, its dose, and everything that must be settled about it. */
export function MedicineRow({ med, index, review, alerts, draft, onRemove }: MedicineRowProps) {
  const [open, setOpen] = useState<'match' | 'salt' | null>(null);
  const [settledName, setSettledName] = useState<string | null>(null);
  const root = useRef<HTMLLIElement>(null);
  const allergies = draft.workspace.patient.allergies.map((a) => a.substance);

  const name = medicineName(med);
  const heardOnly = review !== null && review.flags.includes('QUOTE_UNCHECKED');
  const unsureMatch =
    review !== null &&
    ((review.status === 'AMBER' && !heardOnly) || review.flags.includes('LOW_MATCH')) &&
    settledName !== name.toLowerCase();
  const candidates = (review?.candidates ?? []).slice(0, 3);

  const change = (patch: Partial<RxDraftDrug>) => {
    draft.changeMedicines(
      draft.rx.medications.map((m, i) => (i === index ? { ...m, ...patch } : m)),
    );
    // Choosing a value for a copied dose is confirming it.
    if ('dose' in patch || 'frequency' in patch || 'duration' in patch) draft.confirmDose(index);
  };
  /** The words just pressed are gone, so the keyboard goes back to this medicine. */
  const close = () => {
    setOpen(null);
    root.current?.focus();
  };

  return (
    <li
      ref={root}
      tabIndex={-1}
      data-med-row={index}
      aria-label={name}
      className="flex flex-col gap-1 border-b border-soma-row py-3 focus:outline-none"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        close();
      }}
    >
      <div className={row}>
        <span className="min-w-0 text-soma-lg font-bold">
          {`${index + 1}. `}
          {unsureMatch ? (
            <button
              type="button"
              aria-expanded={open === 'match'}
              onClick={() => setOpen(open === 'match' ? null : 'match')}
              className="min-h-[44px] text-left underline decoration-safety-amber decoration-2 underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen md:min-h-[40px]"
            >
              {name}
            </button>
          ) : (
            <span>{name}</span>
          )}
        </span>
        <WordAction
          aria-expanded={open === 'salt'}
          aria-label={
            med.generic_salt ? `Change salt: ${med.generic_salt}` : `Add salt for ${name}`
          }
          className="!whitespace-normal text-left !font-normal !text-soma-muted"
          onClick={() => setOpen(open === 'salt' ? null : 'salt')}
        >
          {med.generic_salt ?? 'Add salt'}
        </WordAction>
        <WordAction
          className="ml-auto"
          aria-label={`Remove ${name}`}
          onClick={() => onRemove(index)}
        >
          Remove
        </WordAction>
      </div>

      {open === 'match' && (
        <div className="soma-in bg-soma-wash px-4 py-2">
          <p className="text-soma-amber">Is this the medicine you meant?</p>
          <div className={row}>
            {candidates.map((c) => (
              <WordAction
                key={c.drug_id ?? c.brand}
                className="!whitespace-normal text-left"
                onClick={() => {
                  change({ brand: c.brand, generic_salt: c.generic_salt ?? med.generic_salt });
                  setSettledName(c.brand.toLowerCase());
                  close();
                }}
              >
                {c.generic_salt ? `${c.brand} (${c.generic_salt})` : c.brand}
              </WordAction>
            ))}
            {candidates.length === 0 && (
              <span>No similar medicine in the list. Check the name and the salt.</span>
            )}
            <WordAction
              className="!whitespace-normal text-left"
              onClick={() => {
                setSettledName(name.toLowerCase());
                close();
              }}
            >{`Keep “${name}” as typed`}</WordAction>
          </div>
        </div>
      )}

      {open === 'salt' && (
        <SaltEditor
          salt={med.generic_salt}
          suggestions={candidates.map((c) => c.generic_salt).filter((s) => s !== null)}
          onSet={(salt) => {
            change({ generic_salt: salt });
            close();
          }}
        />
      )}

      <DoseFields med={med} onChange={change} />

      {draft.repeated.has(index) && (
        <div data-repeated-dose-row={index} className={row}>
          <span className="text-soma-amber">Copied from the last prescription.</span>
          <WordAction
            data-confirm-repeated-dose={index}
            aria-label={`Confirm dose for ${name}`}
            onClick={() => {
              draft.confirmDose(index);
              root.current?.focus();
            }}
          >
            Confirm dose
          </WordAction>
        </div>
      )}

      {draft.ungrounded.includes(index) && (
        <div data-ungrounded-row={index} className={row}>
          {med.source_quote && !review?.flags.includes('UNGROUNDED') ? (
            <span className="min-w-0 text-soma-amber">{`Heard: “${med.source_quote}”`}</span>
          ) : (
            <span className="font-semibold text-soma-red">Not heard in the recording.</span>
          )}
          <WordAction
            onClick={() => {
              draft.keepMedicine(index);
              root.current?.focus();
            }}
          >
            {heardOnly || !review?.flags.includes('UNGROUNDED') ? 'Confirm' : 'Keep'}
          </WordAction>
          <WordAction onClick={() => onRemove(index)}>Remove</WordAction>
        </div>
      )}

      {allergies.length > 0 && alerts.some(contentUnknown) && (
        <p className="py-1 font-semibold text-soma-red">
          {`This patient is allergic to ${allergies.join(', ')}. Soma can't tell whether this medicine contains it.`}
        </p>
      )}

      {alerts.map((alert) => (
        <MedicineAlert
          key={safetyAlertKey(alert)}
          alert={alert}
          medications={draft.rx.medications}
          reason={draft.reasons[safetyAlertKey(alert)]}
          onReason={draft.setReason}
          onClear={draft.clearReason}
          onRemove={onRemove}
        />
      ))}
    </li>
  );
}

function SaltEditor({
  salt,
  suggestions,
  onSet,
}: {
  salt: string | null;
  suggestions: readonly string[];
  onSet: (salt: string) => void;
}) {
  const [text, setText] = useState(salt ?? '');
  const set = () => {
    if (text.trim()) onSet(text.trim());
  };
  return (
    <div className="soma-in bg-soma-wash px-4 py-2">
      {suggestions.length > 0 && (
        <div className={row}>
          {[...new Set(suggestions)].map((s) => (
            <WordAction key={s} className="!whitespace-normal text-left" onClick={() => onSet(s)}>
              {s}
            </WordAction>
          ))}
        </div>
      )}
      <div className="flex items-end gap-x-6">
        <Field
          label="Salt and strength"
          className="flex-1"
          autoFocus
          placeholder="Paracetamol 650 mg"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
            e.preventDefault();
            set();
          }}
        />
        <WordAction disabled={!text.trim()} onClick={set}>
          Set salt
        </WordAction>
      </div>
    </div>
  );
}
