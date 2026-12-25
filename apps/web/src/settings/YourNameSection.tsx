import { Field, FilledButton } from '@clinic-os/ui';
import { useState, type FormEvent } from 'react';
import { saveMyName } from '../lib/clinic-api';
import { SectionTitle } from './SectionTitle';
import type { Settings } from './useSettings';

/** Everyone's own name. Someone who signed in by email code starts as "New user". */
export function YourNameSection({
  settings,
  notify,
}: {
  settings: Settings;
  notify: (message: string) => void;
}) {
  const [name, setName] = useState(settings.me?.name ?? '');
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    settings.setError(null);
    setSaving(true);
    try {
      await saveMyName(name.trim());
      settings.renamedMe(name.trim());
      notify('Your name is saved');
    } catch (err) {
      settings.setError(err instanceof Error ? err.message : 'Your name was not saved. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="flex max-w-md flex-col gap-4">
      <div>
        <SectionTitle>Your name</SectionTitle>
        <p className="text-soma-muted">The clinic sees this name next to what you do.</p>
      </div>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col items-start gap-4">
        <Field
          label="Full name"
          required
          maxLength={120}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <FilledButton type="submit" busy={saving} busyLabel="Saving" disabled={!name.trim()}>
          Save name
        </FilledButton>
      </form>
    </section>
  );
}
