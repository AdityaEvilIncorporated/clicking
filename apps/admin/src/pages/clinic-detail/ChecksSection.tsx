import { CHECK_NAMES, type SwitchableCheck } from '@clinic-os/schemas';
import { Dialog, FilledButton, OnOff, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { Heading, Problem, TextArea } from '../../components/bits';
import { setClinicCheck, type AdminClinicCheck } from '../../lib/admin-api';

/** What the doctor loses, said before the switch goes off. */
const WHAT_STOPS: Readonly<Record<SwitchableCheck, string>> = {
  allergy:
    'The doctor gets no warning when a medicine matches an allergy saved for the patient. The saved allergies still show at the top of the visit.',
  duplicate: 'The doctor gets no warning when the same medicine is in the prescription twice.',
  max_dose: 'The doctor gets no warning when the day’s total is above the highest daily dose.',
  schedule: 'The doctor gets no note that a medicine is Schedule H1 or X.',
  missing_dose:
    'A prescription can be approved without a dose, how often or the number of days. Soma never fills them in. The paper says “Not written”.',
};

const MIN_REASON = 5;

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });

/** The prescription checks of one clinic (D-067). Off needs a reason, and the doctor is told. */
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
  const [asking, setAsking] = useState<SwitchableCheck | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(
    check: SwitchableCheck,
    change: { off: true; reason: string } | { off: false },
  ) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await setClinicCheck(clinicId, check, change));
      setAsking(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Prescription checks" className="flex flex-col gap-2">
      <Heading>Prescription checks</Heading>
      <p className="text-soma-muted">
        They run on every prescription. The doctor sees which ones are off. Patient consent is not
        here: it is always asked before a recording.
      </p>
      <div>
        {checks.map((check) => (
          <div key={check.id} data-check={check.id} className="border-b border-soma-row py-1">
            <OnOff
              label={CHECK_NAMES[check.id]}
              checked={!check.off}
              disabled={busy || !canChange}
              onChange={(on) => {
                if (on) return void save(check.id, { off: false });
                setReason('');
                setError(null);
                setAsking(check.id);
              }}
            />
            {check.off && (
              <p className="break-words text-soma-sm font-semibold text-soma-amber">
                {`Off since ${check.changed_at ? day(check.changed_at) : 'an unknown day'}${
                  check.changed_by ? `, by ${check.changed_by}` : ''
                }. Reason: ${check.reason ?? 'none saved'}`}
              </p>
            )}
          </div>
        ))}
      </div>
      {asking === null && <Problem text={error} />}
      <Dialog
        open={asking !== null}
        title={asking ? `Switch off: ${CHECK_NAMES[asking]}?` : ''}
        onClose={() => {
          if (!busy) setAsking(null);
        }}
        actions={
          <>
            <WordAction disabled={busy} onClick={() => setAsking(null)}>
              Keep it on
            </WordAction>
            <FilledButton
              busy={busy}
              busyLabel="Saving"
              disabled={reason.trim().length < MIN_REASON}
              onClick={() => {
                if (asking) void save(asking, { off: true, reason: reason.trim() });
              }}
            >
              Switch off
            </FilledButton>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p>{asking && WHAT_STOPS[asking]}</p>
          <p className="font-semibold">
            The clinic’s agreement describes these checks. Tell the clinic in writing first.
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
    </section>
  );
}
