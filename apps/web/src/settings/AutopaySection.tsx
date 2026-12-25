import { Dialog, Field, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { useEffect, useId, useState, type FormEvent } from 'react';
import {
  approveOwnerAutopay,
  fetchOwnerAutopay,
  stopOwnerAutopay,
  type OwnerAutopayDto,
  type OwnerAutopayTermsDto,
} from '../lib/owner-api';

const PERIOD_WORDS: Record<OwnerAutopayTermsDto['billing_period'], string> = {
  monthly: 'every month',
  quarterly: 'every 3 months',
  half_yearly: 'every 6 months',
  yearly: 'every year',
};
const dayFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const day = (d: string) => dayFormat.format(new Date(`${d}T00:00:00Z`));
const rupees = (paise: number) =>
  `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100)}`;
const LIMIT_PAISE = 1_500_000;

/** Exactly the terms that are approved, before and after. */
function Terms({ terms }: { terms: OwnerAutopayTermsDto }) {
  const rows: [string, string][] = [
    ['Amount', `${rupees(terms.amount_paise)} ${PERIOD_WORDS[terms.billing_period]}`],
    ['The most per charge', rupees(terms.max_paise)],
    ['First charge', day(terms.first_charge_on)],
    ['Ends', terms.ends_on ? day(terms.ends_on) : 'When you stop it'],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-3 tabular-nums sm:grid-cols-4">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt className="text-soma-sm text-soma-muted">{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Autopay for the clinic's owner: approve it, see the next charge, stop it (T-113). */
export function AutopaySection() {
  const formId = useId();
  const [data, setData] = useState<OwnerAutopayDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState<'approve' | 'stop' | null>(null);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    fetchOwnerAutopay().then(
      (next) => {
        if (!cancelled) setData(next);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (failed) {
    return (
      <MessageLine tone="danger" lead="Autopay did not load.">
        <WordAction onClick={() => setAttempt((n) => n + 1)}>Try again</WordAction>
      </MessageLine>
    );
  }
  // Most clinics have no autopay: then there is nothing to say about it.
  if (!data || (!data.current && !data.waiting && !data.stopped_by)) return null;
  const { current, waiting, upcoming, next_on } = data;
  const lastFailed = data.charges[0]?.status === 'failed' ? data.charges[0] : null;

  const close = () => {
    if (busy) return;
    setOpen(null);
    setError(null);
  };
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    try {
      const message = await work();
      if (message === null) return; // The browser is leaving for the payment page.
      setDone(message);
      setOpen(null);
      setAttempt((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'It did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };
  const approve = (e: FormEvent) => {
    e.preventDefault();
    const digits = phone.replace(/\D/g, '').replace(/^(?:0|91)(?=\d{10}$)/, '');
    if (!/^[6-9]\d{9}$/.test(digits)) {
      setError('Enter a 10-digit mobile number.');
      return;
    }
    void run(async () => {
      if (!waiting) return '';
      const { checkout } = await approveOwnerAutopay(waiting.id, digits);
      if (!checkout) return 'Autopay is on.';
      window.location.assign(checkout);
      return null;
    });
  };
  const stop = () =>
    void run(async () => {
      const { confirmed } = await stopOwnerAutopay();
      return confirmed
        ? 'Autopay is stopped.'
        : 'Autopay is stopped here. Your UPI app may show it for up to an hour.';
    });

  return (
    <section aria-label="Autopay" className="flex flex-col gap-3">
      <h2 className="text-soma-h2 font-semibold">Autopay</h2>
      {done ? <MessageLine lead={done} /> : null}
      {waiting ? (
        <div className="flex flex-col gap-3 bg-soma-wash px-4 py-3">
          <p>
            <strong className="font-semibold">
              {waiting.status === 'approving'
                ? 'Waiting for your approval in your UPI app.'
                : current
                  ? 'New terms are waiting for your approval.'
                  : 'Autopay to AnAtom, for Soma.'}
            </strong>{' '}
            {current
              ? 'The old terms stay until you approve.'
              : 'Nothing is charged before you approve.'}
          </p>
          <Terms terms={waiting} />
          <p className="text-soma-muted">
            You are told the amount and the date at least 24 hours before each charge. You can stop
            at any time, here or in your UPI app.
            {waiting.max_paise > LIMIT_PAISE
              ? ' Charges above ₹15,000 need your approval each time.'
              : ''}
          </p>
          <div className="flex flex-wrap items-center gap-6">
            <FilledButton onClick={() => setOpen('approve')}>Approve in UPI app</FilledButton>
            {!current ? <WordAction onClick={() => setOpen('stop')}>Say no</WordAction> : null}
          </div>
        </div>
      ) : null}
      {current ? (
        <>
          <p>
            <strong className="font-semibold">
              {current.status === 'active' ? 'On.' : 'Paused.'}
            </strong>{' '}
            {upcoming
              ? `${rupees(upcoming.amount_paise)} is charged on ${day(upcoming.charge_on)} for Soma, for the period from ${day(upcoming.period_from)}.`
              : current.status === 'paused'
                ? current.paused_by === 'clinic'
                  ? 'You paused it in your UPI app. You can resume it there.'
                  : 'Nothing is charged for now.'
                : next_on
                  ? `The next charge is on ${day(next_on)}.`
                  : 'No more charges are planned.'}
          </p>
          <Terms terms={current} />
          <div>
            <WordAction onClick={() => setOpen('stop')}>Stop autopay</WordAction>
          </div>
        </>
      ) : null}
      {!current && !waiting ? <p>Autopay is off. Nothing more is charged.</p> : null}
      {lastFailed ? (
        <MessageLine tone="warn" lead="The last charge did not go through.">
          {rupees(lastFailed.amount_paise)} on {day(lastFailed.charge_on)}. Contact us to pay
          another way.
        </MessageLine>
      ) : null}
      {current?.practice || waiting?.practice ? (
        <p className="text-soma-muted">This is a practice run. No money moves.</p>
      ) : null}

      <Dialog
        open={open === 'approve'}
        title="Approve autopay"
        onClose={close}
        actions={
          <>
            <WordAction disabled={busy} onClick={close}>
              Cancel
            </WordAction>
            <FilledButton type="submit" form={formId} busy={busy} busyLabel="Opening">
              Continue
            </FilledButton>
          </>
        }
      >
        <form id={formId} noValidate className="flex flex-col gap-4" onSubmit={approve}>
          <p>You approve these terms in your own UPI app, on the payment company’s page.</p>
          <Field
            label="Your mobile number, for the payment company"
            type="tel"
            inputMode="numeric"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
          {error ? <MessageLine tone="danger" lead={error} /> : null}
        </form>
      </Dialog>
      <Dialog
        open={open === 'stop'}
        title={current ? 'Stop autopay' : 'Say no to autopay'}
        onClose={close}
        actions={
          <>
            <WordAction disabled={busy} onClick={close}>
              {current ? 'Keep it' : 'Cancel'}
            </WordAction>
            <FilledButton busy={busy} busyLabel="Stopping" onClick={stop}>
              {current ? 'Stop autopay' : 'Say no'}
            </FilledButton>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p>Nothing more is charged. Soma keeps working, and you pay another way.</p>
          {error ? <MessageLine tone="danger" lead={error} /> : null}
        </div>
      </Dialog>
    </section>
  );
}
