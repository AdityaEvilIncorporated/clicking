import type { RxDraftDrug } from '@clinic-os/schemas';
import { Field, SelectField, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import {
  DOSE_OPTIONS,
  DURATION_OPTIONS,
  durationFromKey,
  durationKey,
  FREQUENCY_OPTIONS,
  TIMING_OPTIONS,
  withCurrent,
  type Option,
} from '../../consult/medicines';
import { formatDurationLong } from '../../lib/consult-api';

/** Not a dose anyone could type, so it can never end up in the prescription. */
const OTHER = '\u0000other';

const asOption = (value: string | null): Option | null => (value ? { value, label: value } : null);

const RED =
  '[&_select]:border-b-2 [&_select]:border-soma-red [&_select]:font-semibold [&_select]:text-soma-red';

function Pick({
  label,
  field,
  ask,
  question,
  value,
  options,
  onPick,
}: {
  label: string;
  field: string;
  /** First line of the list while nothing is chosen. */
  ask: string;
  /** Said in red while nothing is chosen. */
  question: string;
  value: string | null;
  options: readonly Option[];
  onPick: (value: string) => void;
}) {
  const missing = value === null;
  return (
    <SelectField
      label={label}
      value={value ?? ''}
      onChange={(e) => onPick(e.target.value)}
      {...(missing ? { error: question, 'data-missing-field': field, className: RED } : {})}
    >
      {missing && (
        <option value="" disabled>
          {ask}
        </option>
      )}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </SelectField>
  );
}

export interface DoseFieldsProps {
  med: RxDraftDrug;
  onChange: (patch: Partial<RxDraftDrug>) => void;
}

/** Dose, how often, when and how long. A value nobody gave stays empty, red, and blocks Approve. */
export function DoseFields({ med, onChange }: DoseFieldsProps) {
  const [typing, setTyping] = useState(false);
  const [dose, setDose] = useState('');
  const setOwnDose = () => {
    if (!dose.trim()) return;
    onChange({ dose: dose.trim() });
    setTyping(false);
  };
  return (
    <>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
        <Pick
          label="Dose"
          field="dose"
          ask="Select dose"
          question="How much?"
          value={med.dose}
          options={[
            ...withCurrent(DOSE_OPTIONS, asOption(med.dose)),
            { value: OTHER, label: 'Type another' },
          ]}
          onPick={(value) => {
            if (value !== OTHER) {
              setTyping(false);
              onChange({ dose: value });
              return;
            }
            // Until the new dose is set there is none: the old one must not be approved by mistake.
            setDose(med.dose ?? '');
            setTyping(true);
            onChange({ dose: null });
          }}
        />
        <Pick
          label="How often"
          field="frequency"
          ask="Select"
          question="How often?"
          value={med.frequency}
          options={withCurrent(FREQUENCY_OPTIONS, asOption(med.frequency))}
          onPick={(value) => onChange({ frequency: value as RxDraftDrug['frequency'] })}
        />
        <SelectField
          label="When"
          value={med.instructions ?? ''}
          onChange={(e) => onChange({ instructions: e.target.value || null })}
        >
          {withCurrent(TIMING_OPTIONS, asOption(med.instructions)).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SelectField>
        <Pick
          label="Days"
          field="duration"
          ask="Select"
          question="How many days?"
          value={med.duration === null ? null : durationKey(med.duration)}
          options={withCurrent(
            DURATION_OPTIONS,
            med.duration === null
              ? null
              : { value: durationKey(med.duration), label: formatDurationLong(med.duration) },
          )}
          onPick={(value) => {
            const next = durationFromKey(value);
            if (next) onChange({ duration: next });
          }}
        />
      </div>
      {typing && (
        <div className="flex items-end gap-x-6">
          <Field
            label="Type the dose"
            className="w-40"
            autoFocus
            value={dose}
            onChange={(e) => setDose(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.ctrlKey || e.metaKey) return;
              e.preventDefault();
              setOwnDose();
            }}
          />
          <WordAction disabled={!dose.trim()} onClick={setOwnDose}>
            Set dose
          </WordAction>
        </div>
      )}
    </>
  );
}
