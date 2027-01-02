import { CHECK_NAMES, type ClinicCheckId } from '@clinic-os/schemas';
import { Dialog, FilledButton, OnOff, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { Heading, Problem, TextArea } from '../../components/bits';
import { setClinicCheck, type AdminClinicCheck } from '../../lib/admin-api';

/** What the doctor loses, said before the switch goes off. */
const WHAT_STOPS: Readonly<Record<ClinicCheckId, string>> = {
  allergy:
    'The doctor gets no warning when a medicine matches an allergy saved for the patient. The saved allergies still show at the top of the visit.',
  duplicate: 'The doctor gets no warning when the same medicine is in the prescription twice.',
  max_dose: 'The doctor gets no warning when the day’s total is above the highest daily dose.',
  schedule: 'The doctor gets no note that a medicine is Schedule H1 or X.',
  missing_dose:
    'A prescription can be approved without a dose, how often or the number of days. Soma never fills them in. The paper says “Not written”.',
  voice_test:
    'Voice through paid Google can be switched on for this clinic without a passed test. It can then write a wrong medicine or a dose that nobody said. The doctor is told that voice is untested here.',
};

/** What the Super Admin must do first. */
const TELL_FIRST = {
  prescription: 'The clinic’s agreement describes these checks. Tell the clinic in writing first.',
  voice_test:
    'Tell the doctor first: check every line of a voice draft before approving it. Patients are still asked before every recording.',
};

const MIN_REASON = 5;

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });

/** Says since when a check is off, who did it and why. */
export const offSince = (check: AdminClinicCheck) =>
  `Off since ${check.changed_at ? day(check.changed_at) : 'an unknown day'}${
    check.changed_by ? `, by ${check.changed_by}` : ''
  }. Reason: ${check.reason ?? 'none saved'}`;

/** Asks for the reason, then switches the check off. */
export function SwitchOffDialog({
  clinicId,
  check,
  onClose,
  onChanged,
}: {
  clinicId: string;
  /** null: closed. */
  check: ClinicCheckId | null;
  onClose: () => void;
  onChanged: (checks: AdminClinicCheck[]) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setReason('');
    setError(null);
    onClose();
  }

  async function save(id: ClinicCheckId) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await setClinicCheck(clinicId, id, { off: true, reason: reason.trim() }));
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={check !== null}
      title={check ? `Switch off: ${CHECK_NAMES[check]}?` : ''}
      onClose={() => {
        if (!busy) close();
      }}
      actions={
        <>
          <WordAction disabled={busy} onClick={close}>
            Keep it on
          </WordAction>
          <FilledButton
            busy={busy}
            busyLabel="Saving"
            disabled={reason.trim().length < MIN_REASON}
            onClick={() => {
              if (check) void save(check);
            }}
          >
            Switch off
          </FilledButton>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p>{check && WHAT_STOPS[check]}</p>
        <p className="font-semibold">
          {TELL_FIRST[check === 'voice_test' ? 'voice_test' : 'prescription']}
        </p>
        <TextArea
          label="Reason (it is kept; never write about a patient)"
          maxLength={300}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <Problem text={error} />
      </div>
    </Dialog>
  );
}

/** The safety checks of one clinic (D-067, D-068). Off needs a reason, and the doctor is told. */
export function ChecksSection({
  clinicId,
  checks,
  canChange,
  onChanged,
}: {
  clinicId: string;
  checks: readonly AdminClinicCheck[];
  canChange: boolean;
  onChanged: (checks: AdminClinicCheck[]) => void;
}) {
  const [asking, setAsking] = useState<ClinicCheckId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function switchOn(check: ClinicCheckId) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await setClinicCheck(clinicId, check, { off: false }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Safety checks" className="flex flex-col gap-2">
      <Heading>Safety checks</Heading>
      <p className="text-soma-muted">
        The doctor sees which ones are off. Patient consent is not here: it is always asked before a
        recording.
      </p>
      <div>
        {checks.map((check) => (
          <div key={check.id} data-check={check.id} className="border-b border-soma-row py-1">
            <OnOff
              label={CHECK_NAMES[check.id]}
              checked={!check.off}
              disabled={busy || !canChange}
              onChange={(on) => {
                if (on) return void switchOn(check.id);
                setError(null);
                setAsking(check.id);
              }}
            />
            {check.off && (
              <p className="break-words text-soma-sm font-semibold text-soma-amber">
                {offSince(check)}
              </p>
            )}
          </div>
        ))}
      </div>
      <Problem text={error} />
      <SwitchOffDialog
        clinicId={clinicId}
        check={asking}
        onClose={() => setAsking(null)}
        onChanged={onChanged}
      />
    </section>
  );
}
