import type { Role } from '@clinic-os/schemas';
import { Area, Field, FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import { useState, type FormEvent } from 'react';
import { inviteClinicStaff } from '../lib/clinic-api';
import { DoctorDetailsFields, NO_DETAILS, profileFrom } from './doctorDetails';
import { notSent } from './mailWords';
import type { Settings } from './useSettings';

export const ROLE_OPTIONS: readonly { value: Role; label: string }[] = [
  { value: 'receptionist', label: 'Receptionist' },
  { value: 'doctor', label: 'Doctor' },
  { value: 'nurse', label: 'Nurse' },
  { value: 'lab', label: 'Lab technician' },
  { value: 'owner', label: 'Owner' },
];

export function InviteForm({
  settings,
  notify,
  onClose,
}: {
  settings: Settings;
  notify: (message: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('receptionist');
  const [details, setDetails] = useState(NO_DETAILS);
  const [inviting, setInviting] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    settings.setError(null);
    setInviting(true);
    try {
      const address = email.trim();
      const res = await inviteClinicStaff({
        email: address,
        full_name: name.trim(),
        role,
        doctor_profile: role === 'doctor' ? { ...profileFrom(details), signature_url: null } : null,
      });
      setName('');
      setEmail('');
      setDetails(NO_DETAILS);
      await settings.reload().catch(() => settings.retry());
      const saved = res.outcome === 'member' ? 'Staff member added.' : 'Invitation saved.';
      const problem = notSent(res.mail, address);
      // A problem stays on the page; good news goes away by itself.
      if (problem) settings.setError(`${saved} ${problem}`);
      else notify(`${saved} An email was sent to ${address}.`);
    } catch (err) {
      settings.setError(err instanceof Error ? err.message : 'Could not save the invitation');
    } finally {
      setInviting(false);
    }
  };

  return (
    <Area tone="side">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <h2 className="text-soma-h2 font-semibold">Invite someone</h2>
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
          <Field
            label="Full name"
            required
            autoFocus
            value={name}
            placeholder="Priya Nair"
            onChange={(e) => setName(e.target.value)}
          />
          <Field
            label="Email"
            required
            type="email"
            value={email}
            placeholder="staff@clinic.in"
            onChange={(e) => setEmail(e.target.value)}
          />
          <SelectField label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </SelectField>
          {role === 'doctor' ? <DoctorDetailsFields value={details} onChange={setDetails} /> : null}
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <FilledButton type="submit" busy={inviting} busyLabel="Sending">
            Send invitation
          </FilledButton>
          <WordAction onClick={onClose}>Close</WordAction>
        </div>
      </form>
    </Area>
  );
}
