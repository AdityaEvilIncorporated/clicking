import { useState, type FormEvent } from 'react';
import { formatPaise, rupeesToPaise, type LabTest } from '../api/schemas';
import { errorText, removeTest, saveTest } from './api-client';
import { ErrorNote, FIELD, LINK_BUTTON, PRIMARY_BUTTON } from './shared';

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
    <label className="flex flex-col gap-gutter-xs font-label text-label-sm text-light-on-surface-variant">
      {label}
      <input
        required={key === 'name'}
        maxLength={max}
        inputMode={key === 'price' ? 'decimal' : 'text'}
        value={draft[key]}
        onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
        className={FIELD}
      />
    </label>
  );

  return (
    <div className="flex flex-col gap-gutter-xl max-w-3xl">
      <form onSubmit={submit} className="flex flex-col gap-gutter-md">
        <div className="grid sm:grid-cols-2 gap-gutter-md">
          {text('name', 'Test name', 120)}
          <label className="flex flex-col gap-gutter-xs font-label text-label-sm text-light-on-surface-variant">
            Sample
            <select
              value={draft.sample_type}
              onChange={(e) => setDraft((d) => ({ ...d, sample_type: e.target.value }))}
              className={FIELD}
            >
              {[...new Set([...sampleTypes, draft.sample_type])].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          {text('unit', 'Unit (optional)', 40)}
          {text('reference_range', 'Reference range, as you want it shown (optional)', 200)}
          {text('price', 'Price in ₹ (optional)', 10)}
        </div>
        <ErrorNote text={error} />
        <div className="flex items-center gap-gutter-lg">
          <button type="submit" disabled={busy} className={PRIMARY_BUTTON}>
            {editing ? 'Save test' : 'Add test'}
          </button>
          {editing && (
            <button type="button" onClick={reset} className={LINK_BUTTON}>
              Stop editing
            </button>
          )}
        </div>
      </form>
      <ul className="divide-y divide-light-outline-variant">
        {tests.map((t) => (
          <li key={t.id} className="py-gutter-sm flex items-center justify-between gap-gutter-lg">
            <span className="font-body text-body-md text-light-on-surface">
              {t.name}
              <span className="text-light-on-surface-variant">
                {` · ${t.sample_type} · ${formatPaise(t.price_paise)}`}
              </span>
            </span>
            <span className="flex gap-gutter-lg shrink-0">
              <button
                type="button"
                aria-label={`Edit ${t.name}`}
                className={LINK_BUTTON}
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
              </button>
              <button
                type="button"
                aria-label={`Remove ${t.name}`}
                disabled={busy}
                className={LINK_BUTTON}
                onClick={() => void run(() => removeTest(t.id), 'Could not remove the test.')}
              >
                Remove
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
