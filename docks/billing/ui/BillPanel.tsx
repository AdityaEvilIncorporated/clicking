import { FilledButton, WordAction } from '@clinic-os/ui';
import { useEffect, useRef } from 'react';
import { formatInrFromPaise, writtenOffPaise } from '../api/schemas';
import { methodsUsed, netByMethod, netNotCash, tokenLabel } from './bills';
import { Line } from './common';
import { METHOD_LABEL, readPaymentDraft, type PaymentDraft } from './money';
import { PaymentFields } from './PaymentFields';
import type { BillingInvoiceDto } from './types';

/** "Take ₹300 in cash", said the way the money is about to be taken. */
function takeLabel(draft: PaymentDraft, paise: number): string {
  const amount = `Take ${formatInrFromPaise(paise)}`;
  if (draft.mode === 'split') return amount;
  if (draft.mode === 'cash') return `${amount} in cash`;
  return `${amount} by ${draft.mode === 'upi' ? 'UPI' : METHOD_LABEL[draft.mode].toLowerCase()}`;
}

/** The chosen bill: what it is for, taking the money, the receipt and the refund. */
export function BillPanel({
  invoice,
  draft,
  busy,
  canRefund,
  canWriteOff,
  hasUpiId,
  receiptBusy,
  onDraft,
  onTake,
  onShowQr,
  onReceipt,
  onRefund,
  onWriteOff,
}: {
  invoice: BillingInvoiceDto;
  draft: PaymentDraft;
  busy: boolean;
  canRefund: boolean;
  canWriteOff: boolean;
  hasUpiId: boolean;
  receiptBusy: boolean;
  onDraft: (next: PaymentDraft) => void;
  onTake: () => void;
  onShowQr: (amountPaise: number) => void;
  onReceipt: () => void;
  onRefund: () => void;
  onWriteOff: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Brings the panel into view and to the keyboard, also when it sits under the list.
  useEffect(() => heading.current?.focus(), [invoice.id]);

  const read = readPaymentDraft(draft, invoice.due_paise);
  const takingPaise = read.payments.reduce((n, p) => n + p.amount_paise, 0);
  const upiPaise = read.payments.find((p) => p.method === 'upi')?.amount_paise ?? 0;
  const gst = invoice.cgst_paise + invoice.sgst_paise;

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2
          ref={heading}
          tabIndex={-1}
          className="font-soma-head text-soma-title focus:outline-none"
        >
          {invoice.patient_name}
        </h2>
        <p className="text-soma-sm text-soma-muted">
          {invoice.patient_code ? `ID: ${invoice.patient_code}, ` : ''}
          {tokenLabel(invoice) ? `Token ${tokenLabel(invoice)}, ` : ''}
          {invoice.invoice_number}
        </p>
        {invoice.doctor_name ? (
          <p className="text-soma-sm text-soma-muted">
            {`Doctor: ${invoice.doctor_name}${invoice.doctor_cabin ? ` (${invoice.doctor_cabin})` : ''}`}
          </p>
        ) : null}
      </div>
      <div>
        {invoice.line_items.map((li) => (
          <Line
            key={li.id}
            label={li.quantity > 1 ? `${li.description} x${li.quantity}` : li.description}
            paise={li.line_total_paise}
          />
        ))}
        {gst > 0 ? <Line label="Includes GST" paise={gst} /> : null}
        <Line label="Bill" paise={invoice.total_paise} />
        {invoice.due_paise > 0 && invoice.paid_paise > 0 ? (
          <Line label={`Already paid, ${methodsUsed(invoice)}`} paise={invoice.paid_paise} />
        ) : null}
        {invoice.refunded_paise > 0 ? (
          <Line label="Refunded" paise={invoice.refunded_paise} />
        ) : null}
        {writtenOffPaise(invoice) > 0 ? (
          <>
            <Line label="Written off" paise={writtenOffPaise(invoice)} />
            <p className="text-soma-sm text-soma-muted">{invoice.write_off_reason}</p>
          </>
        ) : null}
      </div>

      {invoice.due_paise > 0 ? (
        <form
          aria-label={`Collect payment for ${invoice.invoice_number}`}
          className="flex flex-col gap-3 print:hidden"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && !read.problem) onTake();
          }}
        >
          <Line label="To collect" paise={invoice.due_paise} strong />
          <PaymentFields draft={draft} duePaise={invoice.due_paise} onChange={onDraft} />
          {hasUpiId && upiPaise > 0 ? (
            <WordAction className="self-start" onClick={() => onShowQr(upiPaise)}>
              Show UPI QR
            </WordAction>
          ) : null}
          <FilledButton
            type="submit"
            busy={busy}
            busyLabel="Saving"
            disabled={Boolean(read.problem)}
          >
            {takeLabel(draft, takingPaise)}
          </FilledButton>
        </form>
      ) : (
        <div>
          <Line label="Paid" paise={invoice.paid_paise} strong />
          <Line label="Cash" paise={netByMethod(invoice, 'cash')} />
          <Line label="UPI, card and other" paise={netNotCash(invoice)} />
        </div>
      )}

      <div className="flex flex-wrap gap-x-6 print:hidden">
        <WordAction
          aria-label={`Receipt for ${invoice.invoice_number}`}
          busy={receiptBusy}
          onClick={onReceipt}
        >
          Receipt
        </WordAction>
        {canRefund ? (
          <WordAction aria-label={`Refund ${invoice.invoice_number}`} onClick={onRefund}>
            Refund
          </WordAction>
        ) : null}
        {canWriteOff && invoice.due_paise > 0 ? (
          <WordAction aria-label={`Write off ${invoice.invoice_number}`} onClick={onWriteOff}>
            Write off
          </WordAction>
        ) : null}
      </div>
    </div>
  );
}
