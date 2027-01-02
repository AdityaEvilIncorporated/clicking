import { useCallback, useState, type FormEvent } from 'react';
import { Field, OnOff, SkeletonRows, WordAction } from '@clinic-os/ui';
import { Problem, Saved } from '../../components/bits';
import {
  checkGoogleScribe,
  getGoogleScribe,
  saveGoogleScribe,
  setClinicCheck,
  type AdminClinicCheck,
  type AdminGoogleScribe,
  type GoogleScribeSetting,
} from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { offSince, SwitchOffDialog } from './ChecksSection';

const TITLE = 'Voice through paid Google';
const LIMIT = { min: 50, max: 20_000 };

type Tick = 'agreement_in_use' | 'consent_in_use' | 'memory_copy_off';

interface Line {
  title: string;
  done: boolean;
  note?: string;
  /** Only the owner knows, so it is ticked by hand. */
  tick?: Tick;
  /** The voice test: a Super Admin may switch it off for this clinic (D-068). */
  test?: true;
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

function linesOf(g: AdminGoogleScribe, testCheck: AdminClinicCheck | undefined): Line[] {
  return [
    {
      title: 'Paid Google account connected to the server',
      done: g.connected,
      note: g.connected
        ? `Model: ${g.model}.`
        : 'Set the three GOOGLE_SCRIBE names on the server. A free AI Studio key can’t be used.',
    },
    {
      title: 'Google’s temporary copy in memory switched off',
      done: g.memory_copy_off,
      tick: 'memory_copy_off',
      note: 'Google keeps one for up to 24 hours otherwise.',
    },
    {
      title: 'Voice test passed for this clinic with this model',
      done: g.test_passed,
      note: testCheck?.off
        ? offSince(testCheck)
        : 'No made-up doses, and at least 92% of medicines right.',
      test: true,
    },
    {
      title: 'Clinic agreement signed and in use',
      done: g.agreement_in_use,
      tick: 'agreement_in_use',
      note: 'It must say that Google’s staff may listen to a flagged recording.',
    },
    {
      title: 'Patients are asked with the notice that names Google',
      done: g.consent_in_use,
      tick: 'consent_in_use',
      note: 'Print the new consent card, and ask every patient again.',
    },
    {
      title: 'Monthly limit set',
      done: g.monthly_limit_inr !== null,
      ...(g.monthly_limit_inr === null ? {} : { note: `${rupees(g.monthly_limit_inr)} a month.` }),
    },
    {
      title: 'Switched on',
      done: g.enabled,
      ...(g.enabled ? {} : { note: 'The last step. At most two clinics can have it.' }),
    },
  ];
}

/** Paid Google writes the draft for this clinic: its switch, its limit and what must come first. */
export function GoogleScribeSection({
  clinicId,
  canChange,
  testCheck,
  onChecksChanged,
}: {
  clinicId: string;
  /** Only a Super Admin may see or change this; the server refuses everyone else. */
  canChange: boolean;
  /** The voice test's own switch, as the clinic's page loaded it. */
  testCheck: AdminClinicCheck | undefined;
  onChecksChanged: (checks: AdminClinicCheck[]) => void;
}) {
  return (
    <section aria-label={TITLE} className="flex flex-col gap-2 bg-soma-wash p-4">
      {canChange ? (
        <Setting clinicId={clinicId} testCheck={testCheck} onChecksChanged={onChecksChanged} />
      ) : (
        <p>
          <strong className="font-semibold">{TITLE}.</strong> Only a Super Admin can see and change
          this.
        </p>
      )}
    </section>
  );
}

function Setting({
  clinicId,
  testCheck,
  onChecksChanged,
}: {
  clinicId: string;
  testCheck: AdminClinicCheck | undefined;
  onChecksChanged: (checks: AdminClinicCheck[]) => void;
}) {
  const loaded = useLoad(useCallback(() => getGoogleScribe(clinicId), [clinicId]));
  const [saved, setSaved] = useState<AdminGoogleScribe | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [askingOff, setAskingOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const g = saved ?? loaded.data?.google;
  if (!g) {
    return loaded.failed ? (
      <Problem text="Could not load the voice setting." onRetry={() => void loaded.reload()} />
    ) : (
      <SkeletonRows label="Loading the voice setting" rows={3} />
    );
  }

  const text = typed ?? (g.monthly_limit_inr === null ? '' : String(g.monthly_limit_inr));
  const limit =
    /^\d+$/.test(text) && Number(text) >= LIMIT.min && Number(text) <= LIMIT.max
      ? Number(text)
      : null;
  const lines = linesOf(g, testCheck);
  const testOff = testCheck?.off === true;
  const ready = lines.slice(0, -1).every((l) => l.done || (l.test && testOff));

  async function act(work: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await work());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  const save = (patch: Partial<GoogleScribeSetting>, message: string) =>
    act(async () => {
      const { enabled, monthly_limit_inr, agreement_in_use, consent_in_use, memory_copy_off } = g;
      const res = await saveGoogleScribe(clinicId, {
        enabled,
        monthly_limit_inr,
        agreement_in_use,
        consent_in_use,
        memory_copy_off,
        ...patch,
      });
      setSaved(res.google);
      return enabled && !res.google.enabled ? 'Voice switched off for this clinic.' : message;
    });

  function saveLimit(e: FormEvent) {
    e.preventDefault();
    if (limit !== null) void save({ monthly_limit_inr: limit }, 'Limit saved.');
  }

  return (
    <>
      <OnOff
        label={TITLE}
        checked={g.enabled}
        // It can always be switched off. Switching on waits for every step below.
        disabled={busy || (!g.enabled && !ready)}
        onChange={(enabled) => void save({ enabled }, 'Voice switched on for this clinic.')}
      />
      <p>
        Google may handle the sound outside India, and its staff may listen to a recording that its
        checks flag. Switching off stops new recordings at once.
      </p>
      {g.enabled && (!g.connected || (!g.test_passed && !testOff) || g.model_changed) && (
        <p className="font-semibold text-soma-amber">
          {g.model_changed
            ? 'The server now uses another model, so voice is refused. Switch off, test it, then switch on.'
            : 'Something below is no longer done, so voice is refused for now.'}
        </p>
      )}
      <ol aria-label="Steps before voice through paid Google" className="flex flex-col">
        {lines.map(({ title, done: ok, note, tick, test }, i) => (
          <li
            key={title}
            className="flex flex-wrap items-baseline gap-x-6 border-b border-soma-row py-2 md:flex-nowrap"
          >
            <span className={`w-20 shrink-0 font-semibold ${ok ? '' : 'text-soma-amber'}`}>
              {test && testOff && !ok ? 'Off' : ok ? 'Done' : 'Not done'}
            </span>
            <span className="min-w-0 flex-[1_1_240px]">
              {i + 1}. {title}
              {(note || tick) && (
                <span className="block text-soma-sm text-soma-muted">
                  {[note, tick && 'Soma can’t check this, so you tick it.']
                    .filter(Boolean)
                    .join(' ')}
                </span>
              )}
            </span>
            {tick && (
              <WordAction
                aria-label={`${ok ? 'Not done yet' : 'Mark as done'}: ${title}`}
                disabled={busy}
                onClick={() => void save({ [tick]: !ok }, ok ? 'Tick removed.' : 'Marked as done.')}
              >
                {ok ? 'Not done yet' : 'Mark as done'}
              </WordAction>
            )}
            {test && testCheck && (
              <WordAction
                disabled={busy}
                onClick={() => {
                  if (!testOff) return setAskingOff(true);
                  void act(async () => {
                    onChecksChanged(await setClinicCheck(clinicId, 'voice_test', { off: false }));
                    return 'This clinic needs the voice test again.';
                  });
                }}
              >
                {testOff ? 'Switch the test on' : 'Switch the test off'}
              </WordAction>
            )}
            {i === 0 && g.connected && (
              <WordAction
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const res = await checkGoogleScribe();
                    if (!res.accepted) throw new Error(res.problem ?? 'Google did not answer.');
                    return 'Google accepts the account. A made-up sentence was sent.';
                  })
                }
              >
                Check now
              </WordAction>
            )}
          </li>
        ))}
      </ol>
      <form onSubmit={saveLimit} className="flex flex-wrap items-end gap-x-6 gap-y-2">
        <Field
          label="Most to spend in a month, in rupees"
          inputMode="numeric"
          value={text}
          onChange={(e) => setTyped(e.target.value.trim())}
          {...(text !== '' && limit === null ? { error: 'Type a number from 50 to 20,000' } : {})}
        />
        <WordAction type="submit" disabled={busy || limit === null}>
          Save limit
        </WordAction>
      </form>
      <p className="tabular-nums">
        This month: about {g.minutes_this_month} minutes of sound and{' '}
        {rupees(g.spent_inr_this_month)}, tax included. This is an estimate; Google’s bill decides.
        At the limit the doctor is told to type.
      </p>
      <SwitchOffDialog
        clinicId={clinicId}
        check={askingOff ? 'voice_test' : null}
        onClose={() => setAskingOff(false)}
        onChanged={(checks) => {
          onChecksChanged(checks);
          setError(null);
          setDone('Voice test switched off for this clinic.');
        }}
      />
      <Saved text={done} onClose={() => setDone(null)} />
      <Problem text={error} />
    </>
  );
}
