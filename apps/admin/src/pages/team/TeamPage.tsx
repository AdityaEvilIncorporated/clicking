import { useState } from 'react';
import { FilledButton, MessageLine, Table, WordAction } from '@clinic-os/ui';
import { Loaded, SomaPage } from '../../components/SomaPage';
import {
  cancelAdminInvite,
  getAdminPeople,
  type AdminInvite,
  type AdminPeopleResponse,
  type AdminPerson,
} from '../../lib/admin-api';
import { LEVEL_WORDS } from '../../lib/admin-level';
import { useLoad } from '../../lib/use-load';
import { ChangePersonDialog } from './ChangePersonDialog';
import { InviteDialog } from './InviteDialog';
import { peopleProblem } from './people-problem';

const day = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
});

export function TeamPage({ initialPeople }: { initialPeople?: AdminPeopleResponse }) {
  const { data, failed, reload } = useLoad(getAdminPeople, initialPeople);
  const [inviting, setInviting] = useState(false);
  const [changing, setChanging] = useState<AdminPerson | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);

  const finish = (message: string) => {
    setInviting(false);
    setChanging(null);
    setProblem(null);
    setDone(message);
    void reload();
  };

  const cancel = async (invite: AdminInvite) => {
    setCancelling(invite.id);
    setProblem(null);
    try {
      await cancelAdminInvite(invite.id);
      finish(`The invitation for ${invite.email} is cancelled.`);
    } catch (err) {
      setProblem(peopleProblem(err));
    } finally {
      setCancelling(null);
    }
  };

  return (
    <SomaPage
      title="Team"
      intro="The people who can open this admin. Nobody here can see patient records."
      action={<FilledButton onClick={() => setInviting(true)}>Invite someone</FilledButton>}
    >
      {done && <MessageLine lead="Done.">{done}</MessageLine>}
      {problem && (
        <MessageLine tone="danger" lead="Not saved.">
          {problem}
        </MessageLine>
      )}
      <Loaded label="Loading the team" data={data} failed={failed} onRetry={() => void reload()}>
        {({ people, invites }) => (
          <>
            <Table
              caption="People in the admin"
              rows={people}
              rowKey={(p) => p.user_id}
              minWidth={620}
              columns={[
                {
                  id: 'name',
                  header: 'Name',
                  cell: (p) => (
                    <>
                      <strong className="font-semibold">
                        {p.name || p.email}
                        {p.is_you && ' (you)'}
                      </strong>
                      {p.name && <span className="block text-soma-muted">{p.email}</span>}
                    </>
                  ),
                },
                {
                  id: 'can',
                  header: 'Can do',
                  cell: (p) => (
                    <>
                      {LEVEL_WORDS[p.level].name}
                      <span className="block text-soma-muted">{LEVEL_WORDS[p.level].can}</span>
                      {p.is_first && (
                        <span className="block text-soma-muted">
                          The first Super Admin. Nobody can remove them.
                        </span>
                      )}
                    </>
                  ),
                },
                {
                  id: 'authenticator',
                  header: 'Authenticator',
                  cell: (p) => (p.two_factor_enabled ? 'Set up' : 'Not set up yet'),
                },
                {
                  id: 'change',
                  header: '',
                  numeric: true,
                  cell: (p) =>
                    // Nobody resets their own authenticator, so the first one has nothing to change.
                    p.is_first && p.is_you ? null : (
                      <WordAction
                        aria-label={`${p.is_first ? 'Reset authenticator for' : 'Change'} ${p.name || p.email}`}
                        onClick={() => setChanging(p)}
                      >
                        {p.is_first ? 'Reset authenticator' : 'Change'}
                      </WordAction>
                    ),
                },
              ]}
            />
            {invites.length > 0 && (
              <section className="flex flex-col gap-3">
                <h2 className="text-soma-h2 font-semibold">Invited, not joined yet</h2>
                <Table
                  caption="Open invitations"
                  rows={invites}
                  rowKey={(i) => i.id}
                  minWidth={620}
                  columns={[
                    { id: 'email', header: 'Email', cell: (i) => i.email },
                    { id: 'level', header: 'Level', cell: (i) => LEVEL_WORDS[i.level].name },
                    {
                      id: 'until',
                      header: 'Works until',
                      cell: (i) =>
                        i.expired
                          ? 'Run out. Invite them again'
                          : day.format(new Date(i.expires_at)),
                    },
                    {
                      id: 'cancel',
                      header: '',
                      numeric: true,
                      cell: (i) => (
                        <WordAction
                          aria-label={`Cancel the invitation for ${i.email}`}
                          busy={cancelling === i.id}
                          onClick={() => void cancel(i)}
                        >
                          Cancel
                        </WordAction>
                      ),
                    },
                  ]}
                />
              </section>
            )}
          </>
        )}
      </Loaded>
      <InviteDialog open={inviting} onClose={() => setInviting(false)} onDone={finish} />
      {changing && (
        <ChangePersonDialog person={changing} onClose={() => setChanging(null)} onDone={finish} />
      )}
    </SomaPage>
  );
}
