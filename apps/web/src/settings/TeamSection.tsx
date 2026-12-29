import { FilledButton, OnOff, Table, WordAction, type TableColumn } from '@clinic-os/ui';
import { useState } from 'react';
import {
  revokeClinicInvite,
  saveDoctorsFrontDesk,
  sendClinicInvite,
  type ClinicInviteDto,
  type ClinicMemberDto,
} from '../lib/clinic-api';
import { DoctorFees } from './DoctorFees';
import { InviteForm, ROLE_OPTIONS } from './InviteForm';
import { notSent } from './mailWords';
import { SectionTitle } from './SectionTitle';
import { StaffDialog, type StaffAction } from './StaffDialog';
import type { Settings } from './useSettings';

interface Person {
  key: string;
  name: string;
  email: string;
  role: string;
  status: 'Active' | 'Inactive' | 'Invited';
  member?: ClinicMemberDto;
  invite?: ClinicInviteDto;
}

const day = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
});

const roleLabel = (role: string) => ROLE_OPTIONS.find((o) => o.value === role)?.label ?? role;

export function TeamSection({
  settings,
  notify,
}: {
  settings: Settings;
  notify: (message: string) => void;
}) {
  const { members, invites, canEdit, me } = settings;
  const [inviting, setInviting] = useState(false);
  const [action, setAction] = useState<StaffAction | null>(null);
  const [opened, setOpened] = useState(0);
  const [sending, setSending] = useState(false);
  const [savingDesk, setSavingDesk] = useState(false);

  const activeOwners = members.filter((m) => m.active && m.role === 'owner').length;
  // The server refuses these too; hiding them saves the owner a dead end.
  const isLastOwner = (m: ClinicMemberDto) => m.role === 'owner' && activeOwners <= 1;

  const open = (kind: StaffAction['kind'], member: ClinicMemberDto) => {
    setOpened((n) => n + 1);
    setAction({ kind, member });
  };

  const revoke = async (id: string) => {
    settings.setError(null);
    try {
      await revokeClinicInvite(id);
      settings.setInvites((prev) => prev.filter((i) => i.id !== id));
      notify('Invitation revoked');
    } catch (err) {
      settings.setError(err instanceof Error ? err.message : 'Could not revoke invitation');
    }
  };

  const sendAgain = async ({ id, email }: ClinicInviteDto) => {
    settings.setError(null);
    setSending(true);
    try {
      const problem = notSent(await sendClinicInvite(id), email);
      if (problem) settings.setError(problem);
      else notify(`An email was sent to ${email}.`);
      await settings.reload();
    } catch (err) {
      settings.setError(err instanceof Error ? err.message : 'The email was not sent. Try again.');
    } finally {
      setSending(false);
    }
  };

  const changeFrontDesk = async (doctors: boolean) => {
    settings.setError(null);
    setSavingDesk(true);
    try {
      await saveDoctorsFrontDesk(doctors);
      settings.setDoctorsFrontDesk(doctors);
      notify(
        doctors ? 'Doctors can work at the front desk' : 'Only reception works at the front desk',
      );
    } catch (err) {
      settings.setError(err instanceof Error ? err.message : 'This was not saved. Try again.');
    } finally {
      setSavingDesk(false);
    }
  };

  const people: Person[] = [
    ...members.map((m): Person => ({
      key: m.id,
      name: m.full_name,
      email: m.email,
      role: m.role,
      status: m.active ? 'Active' : 'Inactive',
      member: m,
    })),
    ...invites.map((i): Person => ({
      key: i.id,
      name: i.full_name,
      email: i.email,
      role: i.role,
      status: 'Invited',
      invite: i,
    })),
  ];

  const columns: TableColumn<Person>[] = [
    {
      id: 'name',
      header: 'Name',
      cell: (p) => <strong className="font-semibold">{p.name}</strong>,
    },
    { id: 'email', header: 'Email', cell: (p) => p.email },
    {
      id: 'role',
      header: 'Role',
      cell: (p) => {
        const cabin = p.member?.doctor_profile?.cabin;
        const specialty = p.member?.doctor_profile?.specialty;
        const meta = [specialty, cabin].filter(Boolean).join(' · ');
        return (
          <>
            <span>{roleLabel(p.role)}</span>
            {meta ? <span className="block text-soma-sm text-soma-muted">{meta}</span> : null}
          </>
        );
      },
    },
    {
      id: 'status',
      header: 'Status',
      cell: (p) =>
        p.invite ? (
          <span className="text-soma-amber">
            {p.invite.emailed_at
              ? `Invited, emailed ${day.format(new Date(p.invite.emailed_at))}`
              : 'Invited, email not sent'}
          </span>
        ) : (
          p.status
        ),
    },
    {
      id: 'actions',
      header: 'Actions',
      numeric: true,
      cell: ({ member, invite, name }) => {
        if (!canEdit) return null;
        if (invite) {
          return (
            <span className="inline-flex flex-wrap justify-end gap-x-5">
              <WordAction
                aria-label={`Send the invitation to ${name} again`}
                disabled={sending}
                onClick={() => void sendAgain(invite)}
              >
                Send again
              </WordAction>
              <WordAction
                aria-label={`Revoke invite for ${name}`}
                onClick={() => void revoke(invite.id)}
              >
                Revoke
              </WordAction>
            </span>
          );
        }
        if (!member || !member.active || isLastOwner(member)) return null;
        return (
          <span className="inline-flex flex-wrap justify-end gap-x-5">
            {member.role === 'doctor' ? (
              <WordAction
                aria-label={`Edit details of ${member.full_name}`}
                onClick={() => open('details', member)}
              >
                Edit details
              </WordAction>
            ) : null}
            <WordAction
              aria-label={`Change role for ${member.full_name}`}
              onClick={() => open('role', member)}
            >
              Change role
            </WordAction>
            {member.user_id !== me?.id ? (
              <WordAction
                aria-label={`Remove ${member.full_name}`}
                onClick={() => open('remove', member)}
              >
                Remove
              </WordAction>
            ) : null}
          </span>
        );
      },
    },
  ];

  return (
    <section id="set-team" className="flex flex-col gap-4">
      <SectionTitle>Team</SectionTitle>
      {canEdit ? (
        inviting ? (
          <InviteForm settings={settings} notify={notify} onClose={() => setInviting(false)} />
        ) : (
          <div>
            <FilledButton onClick={() => setInviting(true)}>Invite someone</FilledButton>
          </div>
        )
      ) : (
        <p className="text-soma-muted">Only the clinic owner can change the team.</p>
      )}
      {people.length === 0 ? (
        <p className="text-soma-muted">No one has been added yet.</p>
      ) : (
        <Table
          caption="Team"
          columns={columns}
          rows={people}
          rowKey={(p) => p.key}
          minWidth={640}
        />
      )}
      {canEdit && settings.doctorIds.length > 1 ? (
        <DoctorFees settings={settings} notify={notify} />
      ) : null}
      {canEdit ? (
        <div className="max-w-xl">
          <OnOff
            label="Doctors can also work at the front desk"
            checked={settings.doctorsFrontDesk}
            disabled={savingDesk}
            onChange={(on) => void changeFrontDesk(on)}
          />
          <p className="text-soma-sm text-soma-muted">
            Off: a doctor calls patients in and sees them. Reception adds patients, gives tokens and
            takes payments. You can always do both.
          </p>
        </div>
      ) : null}
      <StaffDialog
        key={opened}
        action={action}
        settings={settings}
        notify={notify}
        onClose={() => setAction(null)}
      />
    </section>
  );
}
