import { Choice, Dialog, Field, FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { useEffect, useId, useState, type FormEvent } from 'react';
import {
  approveOwnerAutopay,
  fetchOwnerAutopay,
  stopOwnerAutopay,
  type AutopayMethod,
  type OwnerAutopayDto,
  type OwnerAutopayTermsDto,
} from '../lib/owner-api';
import { day, rupees } from './money';

const PERIOD_WORDS: Record<OwnerAutopayTermsDto['billing_period'], string> = {
  monthly: 'every month',
  quarterly: 'every 3 months',
  half_yearly: 'every 6 months',
  yearly: 'every year',
};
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

const LOOK_EVERY_MS = 10_000;
const LOOK_FOR_MS = 10 * 60_000;

/** Autopay for the clinic's owner: approve it, see the next charge, stop it (T-113). */
export function AutopaySection() {
  const formId = useId();
  const [data, setData] = useState<OwnerAutopayDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState<'approve' | 'stop' | null>(null);
  const [phone, setPhone] = useState('');
  const [method, setMethod] = useState<AutopayMethod | null>(null);
  /** The payment company's page for the approval. It opens beside Soma and doesn't lead back. */
  const [page, setPage] = useState<string | null>(null);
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

  // Back from the payment company's page: ask again what came of it. Razorpay can take a minute
  // before it finds what it just made, so once is not enough.
  const approving = page !== null || data?.waiting?.status === 'approving';
  useEffect(() => {
    if (!approving) return;
    const look = () => {
      if (document.visibilityState === 'visible') setAttempt((n) => n + 1);
    };
    const until = Date.now() + LOOK_FOR_MS;
    const timer = setInterval(() => {
      if (Date.now() < until) look();
      else clearInterval(timer);
    }, LOOK_EVERY_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [approving]);
  const waits = data?.waiting != null;
  useEffect(() => {
    if (!page || waits) return;
    setPage(null);
    setOpen(null);
  }, [page, waits]);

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
    setPage(null);
    setError(null);
  };
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    try {
      const message = await work();
      if (message === null) return; // The page to open is shown now.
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
    const chosen = waiting?.methods.length === 1 ? waiting.methods[0] : method;
    if (!chosen) {
      setError('Choose card or UPI.');
      return;
    }
    void run(async () => {
      if (!waiting) return '';
      const next = await approveOwnerAutopay(waiting.id, digits, chosen);
      if (!next.page) return 'Autopay is on.';
      setPage(next.page);
      return null;
    });
  };
  const stop = () =>
    void run(async () => {
      const { confirmed } = await stopOwnerAutopay();
      return confirmed
        ? 'Autopay is stopped.'
        : 'Autopay is stopped here. Your bank or UPI app may show it for up to an hour.';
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
                ? 'Waiting for your approval on Razorpay’s page.'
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
            at any time, here or with your bank.
            {waiting.max_paise > LIMIT_PAISE
              ? ' Your bank asks you to approve each charge above ₹15,000.'
              : ''}
          </p>
          <div className="flex flex-wrap items-center gap-6">
            <FilledButton onClick={() => setOpen('approve')}>Approve autopay</FilledButton>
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
                  ? 'You paused it at your bank or in your UPI app. You can resume it there.'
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
          {rupees(lastFailed.amount_paise)} on {day(lastFailed.charge_on)}. You can pay it yourself
          under Your bill.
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
            {page ? null : (
              <FilledButton type="submit" form={formId} busy={busy} busyLabel="Preparing">
                Continue
              </FilledButton>
            )}
          </>
        }
      >
        {page ? (
          <div className="flex flex-col gap-4">
            <p>Razorpay takes ₹1 once to check your card or UPI ID. It is not given back.</p>
            <p>
              <a
                href={page}
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-soma-pen underline"
              >
                Open Razorpay’s page
              </a>
              , approve there, and come back here.
            </p>
          </div>
        ) : null}
        <form
          id={formId}
          noValidate
          hidden={page !== null}
          className={page ? undefined : 'flex flex-col gap-4'}
          onSubmit={approve}
        >
          {waiting && waiting.methods.length > 1 ? (
            <Choice
              label="Charge it to"
              options={[
                { value: 'card', label: 'Card' },
                { value: 'upi', label: 'UPI' },
              ]}
              value={method}
              onChange={(next) => {
                setMethod(next);
                setError(null);
              }}
            />
          ) : (
            <p>Autopay is charged to your credit or debit card.</p>
          )}
          <Field
            label="Your mobile number, for Razorpay"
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
