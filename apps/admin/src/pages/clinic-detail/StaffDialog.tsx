import { useState, type FormEvent } from 'react';
import { Dialog, Field, FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import {
  changeClinicStaffRole,
  inviteClinicStaff,
  type AdminClinicDetail,
  type ClinicRole,
  type DoctorDetails,
} from '../../lib/admin-api';
import { mailWords } from '../../lib/invite-mail';

export const ROLE_WORDS: Record<ClinicRole, string> = {
  owner: 'Owner',
  doctor: 'Doctor',
  receptionist: 'Front desk',
  nurse: 'Nurse',
  lab: 'Lab technician',
};

export type StaffSubject =
  { kind: 'invite' } | { kind: 'role'; member: AdminClinicDetail['members'][number] };

export interface StaffDialogProps {
  clinicId: string;
  subject: StaffSubject;
  onClose: () => void;
  onDone: (message: string) => Promise<void>;
}

/** Invite a person, or change what one already there does. */
export function StaffDialog({ clinicId, subject, onClose, onDone }: StaffDialogProps) {
  const member = subject.kind === 'role' ? subject.member : null;
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<ClinicRole>(
    (member?.role as ClinicRole | undefined) ?? 'receptionist',
  );
  const [doctor, setDoctor] = useState({
    registration_number: '',
    council: '',
    qualifications: '',
    specialty: '',
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const details = (): DoctorDetails | null =>
    role === 'doctor'
      ? {
          registration_number: doctor.registration_number.trim(),
          council: doctor.council.trim(),
          qualifications: doctor.qualifications
            .split(',')
            .map((q) => q.trim())
            .filter(Boolean),
          specialty: doctor.specialty.trim(),
        }
      : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      if (member) {
        await changeClinicStaffRole(clinicId, member.id, { role, doctor_profile: details() });
        await onDone(`${member.full_name || member.email} is now ${ROLE_WORDS[role]}.`);
      } else {
        const address = email.trim().toLowerCase();
        const { outcome, mail } = await inviteClinicStaff(clinicId, {
          email: address,
          full_name: fullName.trim(),
          role,
          doctor_profile: details(),
        });
        await onDone(
          outcome === 'member'
            ? `${address} already had an account and has been added. ${mailWords(mail, address)}`
            : `${address} is invited. ${mailWords(mail, address)}`,
        );
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Not saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const doctorField = (key: keyof typeof doctor, label: string) => (
    <Field
      label={label}
      required
      value={doctor[key]}
      onChange={(e) => setDoctor({ ...doctor, [key]: e.target.value })}
    />
  );

  return (
    <Dialog
      open
      title={member ? `Change role of ${member.full_name || member.email}` : 'Invite someone'}
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={onClose}>Cancel</WordAction>
          <FilledButton type="submit" form="staff-form" busy={busy} busyLabel="Saving">
            {member ? 'Save role' : 'Invite'}
          </FilledButton>
        </>
      }
    >
      <form
        id="staff-form"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          void submit(e);
        }}
      >
        {!member && (
          <>
            <Field
              label="Their name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
            <Field
              label="Their email"
              type="email"
              required
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </>
        )}
        <SelectField
          label="Role"
          value={role}
          onChange={(e) => setRole(e.target.value as ClinicRole)}
        >
          {Object.entries(ROLE_WORDS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </SelectField>
        {role === 'doctor' && (
          <>
            {doctorField('registration_number', 'Registration number')}
            {doctorField('council', 'Medical council')}
            {doctorField('qualifications', 'Qualifications, separated by commas')}
            {doctorField('specialty', 'Specialty')}
          </>
        )}
        {problem && (
          <p role="alert" className="font-semibold text-soma-red">
            {problem}
          </p>
        )}
      </form>
    </Dialog>
  );
}
