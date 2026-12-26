import { Dialog, FilledButton, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import type { TakePaymentRequest } from './api-client';
import { PaymentFields, usePayment } from './PaymentFields';
import type { ChosenPayment } from './payment';
import type { BillingGstConfigDto, QueueItemDto } from './types';

export interface PaymentDialogProps {
  item: QueueItemDto;
  token: string;
  defaultFeeInr: number;
  takesSplit: boolean;
  billingGst?: BillingGstConfigDto | null;
  offline: boolean;
  onClose: () => void;
  onSave: (request: TakePaymentRequest, chosen: ChosenPayment) => Promise<void>;
}

/** The fee of a patient already in the queue, who came in by QR, by a booking, or pays later. */
export function PaymentDialog({
  item,
  token,
  defaultFeeInr,
  takesSplit,
  billingGst = null,
  offline,
  onClose,
  onSave,
}: PaymentDialogProps) {
  const payment = usePayment({
    defaultFeeInr,
    takesSplit,
    owedInr: item.fee_amount_paise === null ? null : item.fee_amount_paise / 100,
    billingGst,
    canToggleGst: Boolean(billingGst && !item.invoice_id),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!payment.ready) return;
    setBusy(true);
    setError(null);
    try {
      const { request, chosen } = payment.ready;
      await onSave({ ...request, owed_paise: Math.round(chosen.fee * 100) }, chosen);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The payment was not saved. Try again.');
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={`Payment for token ${token}`}
      onClose={onClose}
      actions={
        <>
          <WordAction disabled={busy} onClick={onClose}>
            Not now
          </WordAction>
          <FilledButton
            busy={busy}
            busyLabel="Saving"
            disabled={offline || !payment.ready}
            onClick={() => void save()}
          >
            Save payment
          </FilledButton>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <PaymentFields
          payment={payment}
          heading={<p className="min-w-0 break-words text-soma-lg">{item.patient_name}</p>}
        />
        {error && (
          <p role="alert" className="font-semibold text-soma-red">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
