import { useState } from 'react';
import { Dialog, FilledButton, Table, WordAction } from '@clinic-os/ui';
import { Heading, Problem } from '../../components/bits';
import {
  cancelClinicInvite,
  removeClinicStaff,
  type AdminClinicDetail,
  type ClinicInvite,
} from '../../lib/admin-api';
import { ROLE_WORDS, StaffDialog, type StaffSubject } from './StaffDialog';

export interface TeamTabProps {
  detail: AdminClinicDetail;
  /** Reloads the clinic and says what was done. */
  onChanged: (message: string) => Promise<void>;
}

type Member = AdminClinicDetail['members'][number];

const day = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
});

const roleWords = (role: string) => ROLE_WORDS[role as keyof typeof ROLE_WORDS] ?? role;

/**
 * No email goes out when someone is invited: they join by signing in with the invited address. This
 * opens a message to them in the admin's own mail program.
 */
export function inviteMail(invite: Pick<ClinicInvite, 'email'>, clinic: string): string {
  const subject = encodeURIComponent(`Join ${clinic} on Soma`);
  const body = encodeURIComponent(
    `You are invited to ${clinic} on Soma. Open Soma and sign in with this email address (${invite.email}) to join.`,
  );
  return `mailto:${encodeURIComponent(invite.email).replace('%40', '@')}?subject=${subject}&body=${body}`;
}

export function TeamTab({ detail, onChanged }: TeamTabProps) {
  const { clinic, members, invites } = detail;
  const [subject, setSubject] = useState<StaffSubject | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const staff = members.filter((m) => m.active);
  const waiting = invites.filter((i) => i.status !== 'revoked');

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      await onChanged(done);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Not saved. Try again.');
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Heading
        action={
          <WordAction onClick={() => setSubject({ kind: 'invite' })}>Invite someone</WordAction>
        }
      >
        Staff
      </Heading>
      <Problem text={problem} />
      {staff.length === 0 ? (
        <p className="text-soma-muted">Nobody has joined this clinic yet.</p>
      ) : (
        <Table
          caption="Staff"
          rows={staff}
          rowKey={(m) => m.id}
          minWidth={520}
          columns={[
            {
              id: 'name',
              header: 'Name',
              cell: (m) => (
                <>
                  <strong className="font-semibold">{m.full_name || m.email}</strong>
                  <span className="block text-soma-sm text-soma-muted">{m.email}</span>
                </>
              ),
            },
            { id: 'role', header: 'Role', cell: (m) => roleWords(m.role) },
            {
              id: 'actions',
              header: 'Change',
              cell: (m) => (
                <div className="flex flex-wrap gap-x-6">
                  <WordAction
                    aria-label={`Change role of ${m.full_name || m.email}`}
                    onClick={() => setSubject({ kind: 'role', member: m })}
                  >
                    Change role
                  </WordAction>
                  <WordAction
                    aria-label={`Remove ${m.full_name || m.email}`}
                    onClick={() => setRemoving(m)}
                  >
                    Remove
                  </WordAction>
                </div>
              ),
            },
          ]}
        />
      )}

      <Heading>Invitations</Heading>
      {waiting.length === 0 ? (
        <p className="text-soma-muted">No invitations.</p>
      ) : (
        <>
          <p className="text-soma-sm text-soma-muted">
            No email is sent by itself. The person joins when they sign in with the invited email.
          </p>
          <Table
            caption="Invitations"
            rows={waiting}
            rowKey={(i) => i.id}
            minWidth={520}
            columns={[
              {
                id: 'who',
                header: 'Invited',
                cell: (i) => (
                  <>
                    <strong className="font-semibold">{i.full_name}</strong>
                    <span className="block text-soma-sm text-soma-muted">
                      {i.email}, {roleWords(i.role)}
                    </span>
                  </>
                ),
              },
              {
                id: 'state',
                header: 'State',
                cell: (i) =>
                  i.status === 'accepted'
                    ? 'Accepted'
                    : `Not accepted yet, invited ${day.format(new Date(i.created_at))}`,
              },
              {
                id: 'actions',
                header: 'Change',
                cell: (i) =>
                  i.status === 'pending' && (
                    <div className="flex flex-wrap gap-x-6">
                      <a
                        className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen"
                        aria-label={`Send again to ${i.email}`}
                        href={inviteMail(i, clinic.name)}
                      >
                        Send again
                      </a>
                      <WordAction
                        aria-label={`Cancel the invitation for ${i.email}`}
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => cancelClinicInvite(clinic.id, i.id),
                            `The invitation for ${i.email} is cancelled.`,
                          )
                        }
                      >
                        Cancel
                      </WordAction>
                    </div>
                  ),
              },
            ]}
          />
        </>
      )}

      {subject && (
        <StaffDialog
          clinicId={clinic.id}
          subject={subject}
          onClose={() => setSubject(null)}
          onDone={async (message) => {
            setSubject(null);
            await onChanged(message);
          }}
        />
      )}
      <Dialog
        open={removing !== null}
        title={`Remove ${removing?.full_name || removing?.email || ''}?`}
        onClose={() => setRemoving(null)}
        actions={
          <>
            <WordAction onClick={() => setRemoving(null)}>Keep them</WordAction>
            <FilledButton
              busy={busy}
              busyLabel="Removing"
              onClick={() => {
                if (removing)
                  void run(
                    () => removeClinicStaff(clinic.id, removing.id),
                    `${removing.full_name || removing.email} is removed.`,
                  );
              }}
            >
              Remove
            </FilledButton>
          </>
        }
      >
        <p>They can no longer open this clinic. What they recorded stays.</p>
      </Dialog>
    </div>
  );
}
