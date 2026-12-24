import { useState, type FormEvent } from 'react';
import { Field, FilledButton, MessageLine } from '@clinic-os/ui';
import { TextArea } from '../../components/bits';
import { updateClinic, type AdminClinicDetail } from '../../lib/admin-api';

export interface DetailsTabProps {
  detail: AdminClinicDetail;
  onSaved: (message: string) => Promise<void>;
}

/** The clinic's name, place and web address. Its phone is set by the clinic itself. */
export function DetailsTab({ detail, onSaved }: DetailsTabProps) {
  const { clinic } = detail;
  const [name, setName] = useState(clinic.name);
  const [city, setCity] = useState(clinic.city ?? '');
  const [address, setAddress] = useState(clinic.address ?? '');
  const [slug, setSlug] = useState(clinic.slug);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const moved = slug.trim() !== clinic.slug;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await updateClinic(clinic.id, {
        name: name.trim(),
        city: city.trim() || null,
        address: address.trim() || null,
        slug: slug.trim(),
      });
      await onSaved('Clinic details saved');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Unable to save the clinic');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(e) => {
        void submit(e);
      }}
    >
      <Field label="Clinic name" required value={name} onChange={(e) => setName(e.target.value)} />
      <Field label="City" value={city} onChange={(e) => setCity(e.target.value)} />
      <TextArea
        label="Address (printed on the letterhead)"
        maxLength={240}
        value={address}
        onChange={(e) => setAddress(e.target.value)}
      />
      <Field
        label="Web address"
        required
        autoCapitalize="none"
        spellCheck={false}
        value={slug}
        onChange={(e) => setSlug(e.target.value.toLowerCase())}
      />
      <p className="text-soma-sm text-soma-muted">
        Used in the clinic's check-in and booking links. Small letters, numbers and hyphens.
      </p>
      {moved && (
        <MessageLine tone="warn" lead="Printed QR codes will stop working.">
          Links already shared stop too. The clinic has to print its QR code again.
        </MessageLine>
      )}
      <p className="text-soma-sm text-soma-muted">The clinic sets its phone number in Settings.</p>
      {problem && (
        <p role="alert" className="font-semibold text-soma-red">
          {problem}
        </p>
      )}
      <div>
        <FilledButton type="submit" busy={busy} busyLabel="Saving">
          Save details
        </FilledButton>
      </div>
    </form>
  );
}
