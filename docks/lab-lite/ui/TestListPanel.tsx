import { Field, FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import { useState, type FormEvent } from 'react';
import { formatPaise, rupeesToPaise, type LabTest } from '../api/schemas';
import { errorText, removeTest, saveTest } from './api-client';
import { ErrorNote } from './shared';

export interface TestListPanelProps {
  tests: LabTest[];
  sampleTypes: string[];
  onChanged: () => Promise<void>;
}

/** The clinic's own test list. Every name, price and range is typed by the clinic. */
export function TestListPanel({ tests, sampleTypes, onChanged }: TestListPanelProps) {
  const blank = {
    name: '',
    sample_type: sampleTypes[0] ?? '',
    unit: '',
    reference_range: '',
    price: '',
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setEditing(null);
    setDraft(blank);
  };
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      reset();
      await onChanged();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const price = draft.price.trim() ? rupeesToPaise(draft.price) : 0;
    if (price === null) {
      setError('Enter the price in rupees, for example 250 or 250.50.');
      return;
    }
    const input = {
      name: draft.name,
      sample_type: draft.sample_type,
      unit: draft.unit,
      reference_range: draft.reference_range,
      price_paise: price,
    };
    void run(() => saveTest(input, editing ?? undefined), 'Could not save the test.');
  };

  const text = (key: 'name' | 'unit' | 'reference_range' | 'price', label: string, max: number) => (
    <Field
      label={label}
      required={key === 'name'}
      maxLength={max}
      inputMode={key === 'price' ? 'decimal' : 'text'}
      value={draft[key]}
      onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
    />
  );

  return (
    <div className="flex max-w-3xl flex-col gap-6 font-soma text-soma-md text-soma-ink">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid sm:grid-cols-2 gap-4">
          {text('name', 'Test name', 120)}
          <SelectField
            label="Sample"
            value={draft.sample_type}
            onChange={(e) => setDraft((d) => ({ ...d, sample_type: e.target.value }))}
          >
            {[...new Set([...sampleTypes, draft.sample_type])].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </SelectField>
          {text('unit', 'Unit (optional)', 40)}
          {text('reference_range', 'Reference range, as you want it shown (optional)', 200)}
          {text('price', 'Price in ₹ (optional)', 10)}
        </div>
        <ErrorNote text={error} />
        <div className="flex items-center gap-6">
          <FilledButton type="submit" disabled={busy}>
            {editing ? 'Save test' : 'Add test'}
          </FilledButton>
          {editing && <WordAction onClick={reset}>Stop editing</WordAction>}
        </div>
      </form>
      <ul>
        {tests.map((t) => (
          <li
            key={t.id}
            className="flex flex-wrap items-center justify-between gap-x-4 border-b border-soma-row py-1"
          >
            <span className="font-semibold">
              {t.name}
              <span className="font-normal text-soma-muted">
                {` · ${t.sample_type} · ${formatPaise(t.price_paise)}`}
              </span>
            </span>
            <span className="flex shrink-0 gap-5">
              <WordAction
                aria-label={`Edit ${t.name}`}
                onClick={() => {
                  setEditing(t.id);
                  setDraft({
                    name: t.name,
                    sample_type: t.sample_type,
                    unit: t.unit ?? '',
                    reference_range: t.reference_range ?? '',
                    price: t.price_paise ? (t.price_paise / 100).toFixed(2) : '',
                  });
                }}
              >
                Edit
              </WordAction>
              <WordAction
                aria-label={`Remove ${t.name}`}
                disabled={busy}
                onClick={() => void run(() => removeTest(t.id), 'Could not remove the test.')}
              >
                Remove
              </WordAction>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
