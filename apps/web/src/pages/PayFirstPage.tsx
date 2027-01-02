import { FilledButton, MessageLine, WordAction } from '@clinic-os/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { fetchOwnerPay, type OwnerPayDto } from '../lib/owner-api';
import { PaySection } from '../settings/PaySection';

/** A payment shows up at the payment company within a minute or so. After this, the button is left. */
const ASK_EVERY_MS = 10_000;
const ASK_TIMES = 30;

/**
 * A new clinic has agreed and not paid yet (T-188). Only the server says that a payment has come in:
 * coming back from the payment page changes nothing by itself.
 */
export function PayFirstPage({
  clinicName,
  onOpen,
  onReport,
  onSignOut,
  otherClinics,
}: {
  clinicName: string;
  /** The payment is in: everything this person may open is asked for again. */
  onOpen: () => void;
  onReport: () => void;
  onSignOut: () => void;
  otherClinics?: ReactNode;
}) {
  const [data, setData] = useState<OwnerPayDto | null>(null);
  const [asked, setAsked] = useState(0);
  const open = data?.waiting === false;
  const started = data?.started === true;

  useEffect(() => {
    if (open) onOpen();
  }, [open, onOpen]);

  useEffect(() => {
    if (!started || open || asked >= ASK_TIMES) return;
    const timer = setTimeout(() => {
      const next = () => setAsked((n) => n + 1);
      if (document.visibilityState !== 'visible') return next();
      fetchOwnerPay()
        .then(setData, () => undefined)
        .finally(next);
    }, ASK_EVERY_MS);
    return () => clearTimeout(timer);
  }, [started, open, asked]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-soma-wash p-6 font-soma">
      <main className="flex w-full max-w-lg flex-col gap-5 bg-soma-band p-6 text-soma-md text-soma-ink">
        <div className="flex flex-col gap-2">
          <h1 className="text-soma-lg font-semibold">Pay to open {clinicName}</h1>
          <p>
            You have agreed to the terms. Soma opens for you and your team when your payment is in.
          </p>
        </div>
        {started ? (
          <MessageLine tone="warn" lead="Your payment has not come in yet.">
            If you have just paid, wait here: Soma opens by itself. If you left without paying, pay
            below.
          </MessageLine>
        ) : null}
        <PaySection onLoaded={setData} />
        {data && !data.due && !open ? (
          <p>You can’t pay online right now. Contact AnAtom to pay another way.</p>
        ) : null}
        {otherClinics}
        <div className="flex flex-wrap items-center gap-4 border-t border-soma-line pt-3">
          {data?.due ? (
            <WordAction onClick={onOpen}>Check again</WordAction>
          ) : (
            <FilledButton onClick={onOpen}>Check again</FilledButton>
          )}
          <WordAction onClick={onReport}>Report a problem</WordAction>
          <WordAction onClick={onSignOut}>Sign out</WordAction>
        </div>
      </main>
    </div>
  );
}
