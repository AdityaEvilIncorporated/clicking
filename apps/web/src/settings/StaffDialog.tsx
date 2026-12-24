import type { Role } from '@clinic-os/schemas';
import { Dialog, Field, MessageLine, SelectField, WordAction, FilledButton } from '@clinic-os/ui';
import { useId, useState, type FormEvent } from 'react';
import { changeStaffRole, removeStaffMember, type ClinicMemberDto } from '../lib/clinic-api';
import { ROLE_OPTIONS } from './InviteForm';
import type { Settings } from './useSettings';

export interface StaffAction {
  kind: 'role' | 'remove';
  member: ClinicMemberDto;
}

export interface StaffDialogProps {
  action: StaffAction | null;
  settings: Settings;
  notify: (message: string) => void;
  onClose: () => void;
}

/** Confirms a role change or a removal before it happens (T-082). */
export function StaffDialog({ action, settings, notify, onClose }: StaffDialogProps) {
  const formId = useId();
  const [role, setRole] = useState<Role>(action?.member.role ?? 'receptionist');
  const [reg, setReg] = useState('');
  const [council, setCouncil] = useState('');
  const [qualifications, setQualifications] = useState('');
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
      } else {
        await changeStaffRole(member.id, {
          role,
          doctor_profile:
            role === 'doctor'
              ? {
                  registration_number: reg.trim(),
                  council: council.trim(),
                  qualifications: qualifications
                    .split(',')
                    .map((q) => q.trim())
                    .filter(Boolean),
                  specialty: null,
                  signature_url: null,
                }
              : null,
        });
      }
      onClose();
      await settings.reload().catch(() => settings.retry());
      notify(kind === 'remove' ? 'Staff member removed' : 'Role changed');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this change');
    } finally {
      setSaving(false);
    }
  };

  const member = action?.member;
  const removing = action?.kind === 'remove';
  const title = !member
    ? ''
    : removing
      ? `Remove ${member.full_name}?`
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
              disabled={role === member?.role}
            >
              Change role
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
                <>
                  <Field
                    label="Registration number"
                    required
                    pattern=".*[^\s,].*"
                    value={reg}
                    onChange={(e) => setReg(e.target.value)}
                  />
                  <Field
                    label="Medical council"
                    required
                    pattern=".*[^\s,].*"
                    value={council}
                    onChange={(e) => setCouncil(e.target.value)}
                  />
                  <Field
                    label="Qualifications (separate with commas)"
                    required
                    pattern=".*[^\s,].*"
                    value={qualifications}
                    onChange={(e) => setQualifications(e.target.value)}
                  />
                </>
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
