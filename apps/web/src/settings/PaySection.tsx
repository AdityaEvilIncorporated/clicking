import { FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import { fetchOwnerPay, startOwnerPayment, type OwnerPayDto } from '../lib/owner-api';
import { day, rupees } from './money';

/** What the clinic owes AnAtom, with one button to pay it by UPI or card (T-180). */
export function PaySection({ onLoaded }: { onLoaded?: (data: OwnerPayDto) => void } = {}) {
  const [data, setData] = useState<OwnerPayDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    fetchOwnerPay().then(
      (next) => {
        if (cancelled) return;
        setData(next);
        onLoaded?.(next);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, onLoaded]);

  if (failed) {
    return (
      <MessageLine tone="danger" lead="Your bill did not load.">
        <WordAction onClick={() => setAttempt((n) => n + 1)}>Try again</WordAction>
      </MessageLine>
    );
  }
  if (!data || (!data.due && !data.last_paid)) return null;
  const { due, last_paid } = data;

  const pay = async (amountPaise: number) => {
    setBusy(true);
    setError(null);
    try {
      const { url } = await startOwnerPayment(amountPaise);
      window.location.assign(url);
      // Still busy: the browser is leaving for the payment page.
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The payment page did not open. Try again.');
      setBusy(false);
      setAttempt((n) => n + 1);
    }
  };

  return (
    <section aria-label="Your bill" className="flex flex-col gap-3">
      <h2 className="text-soma-h2 font-semibold">Your bill</h2>
      {last_paid ? (
        <p>
          {rupees(last_paid.amount_paise)} received on {day(last_paid.on)}. Thank you.
        </p>
      ) : null}
      {due ? (
        <>
          <p className={due.late ? 'text-soma-amber' : undefined}>
            {rupees(due.amount_paise)}{' '}
            {due.late ? 'has been due since' : last_paid ? 'is next, due on' : 'is due on'}{' '}
            {due.due_on ? day(due.due_on) : 'today'}.
          </p>
          {error ? <MessageLine tone="danger" lead={error} /> : null}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <FilledButton
              busy={busy}
              busyLabel="Opening"
              onClick={() => void pay(due.amount_paise)}
            >
              Pay {rupees(due.amount_paise)}
            </FilledButton>
            <span className="text-soma-muted">By UPI or card, on Razorpay’s page.</span>
          </div>
        </>
      ) : null}
      {data.practice ? (
        <p className="text-soma-muted">This is a practice run. No money moves.</p>
      ) : null}
    </section>
  );
}
