import type { Role } from '@clinic-os/schemas';
import { Area, Field, FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import { useState, type FormEvent } from 'react';
import { inviteClinicStaff } from '../lib/clinic-api';
import type { Settings } from './useSettings';

export const ROLE_OPTIONS: readonly { value: Role; label: string }[] = [
  { value: 'receptionist', label: 'Receptionist' },
  { value: 'doctor', label: 'Doctor' },
  { value: 'nurse', label: 'Nurse' },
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
  const [reg, setReg] = useState('');
  const [council, setCouncil] = useState('State Medical Council');
  const [inviting, setInviting] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    settings.setError(null);
    setInviting(true);
    try {
      const res = await inviteClinicStaff({
        email: email.trim(),
        full_name: name.trim(),
        role,
        doctor_profile:
          role === 'doctor'
            ? {
                registration_number: reg.trim() || 'PENDING-REG',
                council: council.trim() || 'State Medical Council',
                qualifications: ['MBBS'],
                specialty: null,
                signature_url: null,
              }
            : null,
      });
      setName('');
      setEmail('');
      setReg('');
      await settings.reload().catch(() => settings.retry());
      notify(res.outcome === 'member' ? 'Staff member added' : 'Staff invitation sent');
    } catch (err) {
      settings.setError(err instanceof Error ? err.message : 'Could not send invitation');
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
          {role === 'doctor' ? (
            <>
              <Field
                label="NMC registration number"
                required
                value={reg}
                placeholder="KMC-10293"
                onChange={(e) => setReg(e.target.value)}
              />
              <Field
                label="Medical council"
                required
                value={council}
                onChange={(e) => setCouncil(e.target.value)}
              />
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-6">
          <FilledButton type="submit" busy={inviting} busyLabel="Sending">
            Send invite
          </FilledButton>
          <WordAction onClick={onClose}>Close</WordAction>
        </div>
      </form>
    </Area>
  );
}
