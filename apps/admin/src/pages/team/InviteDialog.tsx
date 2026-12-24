import { useState, type FormEvent } from 'react';
import { Dialog, Field, FilledButton, WordAction } from '@clinic-os/ui';
import { inviteAdmin, type AdminLevel } from '../../lib/admin-api';
import { LevelChoice } from './LevelChoice';
import { peopleProblem } from './people-problem';

export interface InviteDialogProps {
  open: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}

export function InviteDialog({ open, onClose, onDone }: InviteDialogProps) {
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState<AdminLevel | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const close = () => {
    setEmail('');
    setLevel(null);
    setProblem(null);
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!level) {
      setProblem('Choose what they can do.');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const address = email.trim().toLowerCase();
      await inviteAdmin(address, level);
      close();
      onDone(
        `Ask ${address} to open this admin and sign in with that email within 7 days. No email is sent.`,
      );
    } catch (err) {
      setProblem(peopleProblem(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Invite someone"
      onClose={close}
      actions={
        <>
          <WordAction onClick={close}>Cancel</WordAction>
          <FilledButton type="submit" form="invite-form" busy={busy} busyLabel="Inviting">
            Invite
          </FilledButton>
        </>
      }
    >
      <form
        id="invite-form"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          void submit(e);
        }}
      >
        <Field
          label="Their email"
          type="email"
          required
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <LevelChoice
          value={level}
          onChange={(next) => {
            setLevel(next);
            setProblem(null);
          }}
        />
        {problem && (
          <p role="alert" className="font-semibold text-soma-red">
            {problem}
          </p>
        )}
      </form>
    </Dialog>
  );
}
