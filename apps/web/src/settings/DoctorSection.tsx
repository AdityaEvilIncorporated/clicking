import { Field } from '@clinic-os/ui';
import { resolveSignatureImgSrc } from '../lib/clinic-api';
import { SaveButton } from './SaveButton';
import { SectionTitle } from './SectionTitle';
import type { Settings } from './useSettings';

const FIELDS = [
  { key: 'doctorName', label: 'Full name' },
  { key: 'qualificationsText', label: 'Qualifications', placeholder: 'MBBS, MD' },
  { key: 'regNumber', label: 'Registration number (NMC/IMC)', placeholder: 'KMC-48291' },
  { key: 'council', label: 'Medical council', placeholder: 'Karnataka Medical Council' },
  { key: 'specialty', label: 'Speciality (optional)', placeholder: 'General Medicine' },
  { key: 'cabin', label: 'Cabin / Room (optional)', placeholder: 'Cabin 1' },
] as const;

export function DoctorSection({ settings }: { settings: Settings }) {
  const { form, set, canEdit, hasDetails, uploading, uploadSignature, signatureWaits } = settings;
  const signature = resolveSignatureImgSrc(form.signatureUrl);
  return (
    <section id="set-doctor" className="flex max-w-2xl flex-col gap-4">
      <div>
        <SectionTitle>Doctor and signature</SectionTitle>
        <p className="text-soma-muted">
          These are your own details, printed on the prescriptions you approve.
        </p>
      </div>
      {canEdit && !hasDetails ? (
        <p className="text-soma-amber">
          Your registration details are not saved yet. Add them to approve prescriptions.
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <Field
            key={f.key}
            label={f.label}
            value={form[f.key]}
            disabled={!canEdit}
            {...('placeholder' in f ? { placeholder: f.placeholder } : {})}
            onChange={(e) => set(f.key, e.target.value)}
          />
        ))}
      </div>
      <div>
        <p className="mb-2">Signature</p>
        <div className="flex h-24 w-64 max-w-full items-center justify-center border-b border-soma-field">
          {signature ? (
            <img
              src={signature}
              alt="Uploaded doctor signature"
              className="max-h-20 object-contain"
            />
          ) : (
            <span className="text-soma-muted">No signature yet.</span>
          )}
        </div>
        <label className="inline-flex cursor-pointer items-center font-semibold text-soma-pen underline-offset-4 hover:underline focus-within:outline focus-within:outline-2 focus-within:outline-soma-pen min-h-[44px] md:min-h-[40px]">
          {uploading ? 'Uploading' : signature ? 'Replace signature' : 'Upload signature'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Upload doctor signature"
            disabled={uploading}
            onChange={(e) => {
              const input = e.target;
              const file = input.files?.[0];
              if (file) void uploadSignature(file).finally(() => (input.value = ''));
            }}
            className="sr-only"
          />
        </label>
      </div>
      {signatureWaits ? (
        <p role="alert" className="text-soma-amber">
          This signature is not saved yet. Enter your registration number, medical council and
          qualifications above, then Save.
        </p>
      ) : null}
      <div>
        <SaveButton settings={settings} />
      </div>
    </section>
  );
}
