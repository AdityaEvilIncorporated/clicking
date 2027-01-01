import { useState } from 'react';
import { Dialog, FilledButton, WordAction } from '@clinic-os/ui';
import {
  removeAdmin,
  resetAdminAuthenticator,
  setAdminLevel,
  type AdminLevel,
  type AdminPerson,
} from '../../lib/admin-api';
import { LEVEL_WORDS } from '../../lib/admin-level';
import { LevelChoice } from './LevelChoice';
import { peopleProblem } from './people-problem';

type Step = 'level' | 'reset' | 'remove';

export interface ChangePersonDialogProps {
  person: AdminPerson;
  onClose: () => void;
  onDone: (message: string) => void;
}

export function ChangePersonDialog({ person, onClose, onDone }: ChangePersonDialogProps) {
  // The first Super Admin keeps their level, so only the authenticator is left to change.
  const firstStep: Step = person.is_first ? 'reset' : 'level';
  const [step, setStep] = useState<Step>(firstStep);
  const [level, setLevel] = useState<AdminLevel>(person.level);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const name = person.name || person.email;

  const run = async (change: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setProblem(null);
    try {
      await change();
      // The person's own rights changed: start again with the new menu.
      if (person.is_you) window.location.assign('/');
      else onDone(message);
    } catch (err) {
      setProblem(peopleProblem(err));
    } finally {
      setBusy(false);
    }
  };

  const go = (next: Step) => {
    setProblem(null);
    setStep(next);
  };

  const steps = {
    level: {
      title: `Change ${name}`,
      body: (
        <>
          <LevelChoice value={level} onChange={setLevel} />
          <div className="flex flex-wrap gap-x-6">
            {!person.is_you && (
              <WordAction onClick={() => go('reset')}>Reset authenticator</WordAction>
            )}
            <WordAction onClick={() => go('remove')}>Remove from the admin</WordAction>
          </div>
        </>
      ),
      label: 'Save',
      disabled: level === person.level,
      confirm: () =>
        run(
          () => setAdminLevel(person.user_id, level),
          `${name} is now ${LEVEL_WORDS[level].name}.`,
        ),
    },
    reset: {
      title: 'Reset the authenticator?',
      body: (
        <p>
          {name} is signed out everywhere and sets up a new authenticator at the next sign-in. Until
          then, a code sent to {person.email} is enough to sign in. Do this only when they ask you
          themselves.
        </p>
      ),
      label: 'Reset',
      disabled: false,
      confirm: () =>
        run(
          () => resetAdminAuthenticator(person.user_id),
          `${name} sets up a new authenticator at the next sign-in.`,
        ),
    },
    remove: {
      title: `Remove ${name}?`,
      body: (
        <p>
          They are signed out everywhere now and cannot open this admin. Invitations they sent are
          cancelled.
        </p>
      ),
      label: 'Remove',
      disabled: false,
      confirm: () => run(() => removeAdmin(person.user_id), `${name} is removed and signed out.`),
    },
  };
  const now = steps[step];

  return (
    <Dialog
      open
      title={now.title}
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={step === firstStep ? onClose : () => go(firstStep)}>
            {step === firstStep ? 'Cancel' : 'Back'}
          </WordAction>
          <FilledButton busy={busy} disabled={now.disabled} onClick={() => void now.confirm()}>
            {now.label}
          </FilledButton>
        </>
      }
    >
      {now.body}
      {problem && (
        <p role="alert" className="pt-2 font-semibold text-soma-red">
          {problem}
        </p>
      )}
    </Dialog>
  );
}
