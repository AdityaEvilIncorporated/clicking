import { Field, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { saveDoctorFees } from '../lib/clinic-api';
import type { Settings } from './useSettings';

const MAX_FEE = 50_000;

/** A clinic with several doctors can charge a different fee for each (T-175). Owner only. */
export function DoctorFees({
  settings,
  notify,
}: {
  settings: Settings;
  notify: (message: string) => void;
}) {
  const { members, doctorIds, doctorFees } = settings;
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const doctors = members.filter((m) => m.active && doctorIds.includes(m.user_id));
  const shown = (id: string) => typed[id] ?? doctorFees[id]?.toString() ?? '';
  const wrong = (id: string) => {
    const text = shown(id).trim();
    return text !== '' && !(/^\d+$/.test(text) && Number(text) <= MAX_FEE);
  };

  const save = async () => {
    const fees = Object.fromEntries(
      doctors.flatMap(({ user_id: id }) => {
        const text = shown(id).trim();
        return text ? [[id, Number(text)]] : [];
      }),
    );
    settings.setError(null);
    setSaving(true);
    try {
      await saveDoctorFees(fees);
      settings.setDoctorFees(fees);
      setTyped({});
      notify('Fees saved');
    } catch (err) {
      settings.setError(err instanceof Error ? err.message : 'The fees were not saved. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex max-w-xl flex-col gap-2">
      <h3 className="text-soma-h2">Fee for each doctor</h3>
      <p className="text-soma-sm text-soma-muted">
        Reception sees it when they choose the doctor. Left empty, the clinic’s consultation fee is
        used.
      </p>
      {doctors.map((m) => (
        <Field
          key={m.user_id}
          label={`${m.full_name}, ₹`}
          inputMode="numeric"
          value={shown(m.user_id)}
          onChange={(e) => setTyped((t) => ({ ...t, [m.user_id]: e.target.value }))}
          {...(wrong(m.user_id)
            ? { error: `Enter whole rupees up to ${MAX_FEE.toLocaleString('en-IN')}` }
            : {})}
          className="max-w-xs"
        />
      ))}
      <WordAction
        className="self-start"
        busy={saving}
        busyLabel="Saving"
        disabled={doctors.some((m) => wrong(m.user_id))}
        onClick={() => void save()}
      >
        Save fees
      </WordAction>
    </div>
  );
}
