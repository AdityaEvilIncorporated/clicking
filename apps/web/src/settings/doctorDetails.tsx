import type { DoctorProfile } from '@clinic-os/schemas';
import { Field } from '@clinic-os/ui';

export interface DoctorDetails {
  reg: string;
  council: string;
  qualifications: string;
}

export const NO_DETAILS: DoctorDetails = { reg: '', council: '', qualifications: '' };

export const listFrom = (text: string) =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

export const detailsFrom = (profile: DoctorProfile | null): DoctorDetails =>
  profile
    ? {
        reg: profile.registration_number,
        council: profile.council,
        qualifications: profile.qualifications.join(', '),
      }
    : NO_DETAILS;

export const profileFrom = (details: DoctorDetails, specialty: string | null = null) => ({
  registration_number: details.reg.trim(),
  council: details.council.trim(),
  qualifications: listFrom(details.qualifications),
  specialty,
});

/** Printed on this doctor's prescriptions, so none has a default and none may be left empty. */
export function DoctorDetailsFields({
  value,
  onChange,
}: {
  value: DoctorDetails;
  onChange: (value: DoctorDetails) => void;
}) {
  const field = (key: keyof DoctorDetails, label: string, placeholder: string) => (
    <Field
      label={label}
      required
      pattern=".*[^\s,].*"
      value={value[key]}
      placeholder={placeholder}
      onChange={(e) => onChange({ ...value, [key]: e.target.value })}
    />
  );
  return (
    <>
      {field('reg', 'Registration number', 'KMC-10293')}
      {field('council', 'Medical council', 'Karnataka Medical Council')}
      {field('qualifications', 'Qualifications (separate with commas)', 'MBBS, MD')}
    </>
  );
}
