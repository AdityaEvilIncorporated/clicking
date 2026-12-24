import type { Role } from '@clinic-os/schemas';
import { Dialog, MessageLine, SelectField, WordAction, FilledButton } from '@clinic-os/ui';
import { useId, useState, type FormEvent } from 'react';
import {
  changeDoctorDetails,
  changeStaffRole,
  removeStaffMember,
  type ClinicMemberDto,
} from '../lib/clinic-api';
import { DoctorDetailsFields, detailsFrom, profileFrom } from './doctorDetails';
import { ROLE_OPTIONS } from './InviteForm';
import type { Settings } from './useSettings';

export interface StaffAction {
  kind: 'role' | 'details' | 'remove';
  member: ClinicMemberDto;
}

export interface StaffDialogProps {
  action: StaffAction | null;
  settings: Settings;
  notify: (message: string) => void;
  onClose: () => void;
}

const DONE = {
  role: 'Role changed',
  details: 'Doctor details saved',
  remove: 'Staff member removed',
} as const;

/** Confirms a role change, a doctor's corrected details or a removal (T-082, T-114). */
export function StaffDialog({ action, settings, notify, onClose }: StaffDialogProps) {
  const formId = useId();
  const [role, setRole] = useState<Role>(action?.member.role ?? 'receptionist');
  const [details, setDetails] = useState(() => detailsFrom(action?.member.doctor_profile ?? null));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const close = () => {
    if (!saving) onClose();
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!action) return;
    const { kind, member } = action;
    setError(null);
    setSaving(true);
    try {
      if (kind === 'remove') {
        await removeStaffMember(member.id);
      } else if (kind === 'details') {
        await changeDoctorDetails(
          member.id,
          profileFrom(details, member.doctor_profile?.specialty ?? null),
        );
      } else {
        await changeStaffRole(member.id, {
          role,
          doctor_profile:
            role === 'doctor' ? { ...profileFrom(details), signature_url: null } : null,
        });
      }
      onClose();
      await settings.reload().catch(() => settings.retry());
      notify(DONE[kind]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this change');
    } finally {
      setSaving(false);
    }
  };

  const member = action?.member;
  const removing = action?.kind === 'remove';
  const correcting = action?.kind === 'details';
  const title = !member
    ? ''
    : removing
      ? `Remove ${member.full_name}?`
      : correcting
        ? `Details of ${member.full_name}`
        : `Change role for ${member.full_name}`;

  return (
    <Dialog
      open={action !== null}
      title={title}
      onClose={close}
      actions={
        <>
          <WordAction disabled={saving} onClick={close}>
            Cancel
          </WordAction>
          {removing ? (
            <FilledButton type="submit" form={formId} busy={saving} busyLabel="Saving">
              Remove from clinic
            </FilledButton>
          ) : (
            <FilledButton
              type="submit"
              form={formId}
              busy={saving}
              busyLabel="Saving"
              disabled={!correcting && role === member?.role}
            >
              {correcting ? 'Save details' : 'Change role'}
            </FilledButton>
          )}
        </>
      }
    >
      {member ? (
        <form id={formId} onSubmit={(e) => void confirm(e)} className="flex flex-col gap-3">
          {removing ? (
            <p>
              They lose access to this clinic straight away. Their past work stays in your records,
              and you can invite them again later.
            </p>
          ) : correcting ? (
            <>
              <p>
                These are printed on the prescriptions they approve from now on. Prescriptions
                already approved keep the details they were approved with.
              </p>
              <DoctorDetailsFields value={details} onChange={setDetails} />
            </>
          ) : (
            <>
              <SelectField
                label="New role"
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
              >
                {ROLE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </SelectField>
              {role === 'doctor' && member.role !== 'doctor' ? (
                <DoctorDetailsFields value={details} onChange={setDetails} />
              ) : null}
              {member.role === 'doctor' && role !== 'doctor' ? (
                <p>
                  This clears their doctor registration details. You will need to enter them again
                  to make them a doctor later.
                </p>
              ) : null}
              {member.user_id === settings.me?.id && role !== 'owner' ? (
                <p>You will no longer be able to manage staff or clinic settings.</p>
              ) : null}
            </>
          )}
          {error ? <MessageLine tone="danger" lead={error} /> : null}
        </form>
      ) : null}
    </Dialog>
  );
}
