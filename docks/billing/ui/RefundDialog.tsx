import { Dialog, Field, FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import {
  formatInrFromPaise,
  paiseToDecimalRupees,
  parseRupeesToPaise,
  type PaymentMethod,
} from '../api/schemas';
import { refundInvoice } from './api-client';
import { ErrorLine, Line } from './common';
import { errorText, METHOD_LABEL, METHODS } from './money';
import type { BillingInvoiceDto } from './types';

export function RefundDialog({
  invoice,
  onClose,
  onRefunded,
}: {
  invoice: BillingInvoiceDto;
  onClose: () => void;
  onRefunded: (amountPaise: number) => Promise<void>;
}) {
  const [amount, setAmount] = useState(() => paiseToDecimalRupees(invoice.remaining_paid_paise));
  const [method, setMethod] = useState<PaymentMethod>(invoice.payments[0]?.method ?? 'cash');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const amountPaise = parseRupeesToPaise(amount);
    if (amountPaise === null || amountPaise <= 0) {
      setError('Enter a valid positive refund amount');
      return;
    }
    if (amountPaise > invoice.remaining_paid_paise) {
      setError(
        `Refund cannot exceed remaining paid amount (${formatInrFromPaise(invoice.remaining_paid_paise)})`,
      );
      return;
    }
    if (!reason.trim()) {
      setError('Refund reason is required');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await refundInvoice(invoice.id, {
        amount_paise: amountPaise,
        method,
        reason: reason.trim(),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
      });
      await onRefunded(amountPaise);
    } catch (err) {
      setError(errorText(err, 'The refund was not saved. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      title={`Issue Refund, ${invoice.invoice_number}`}
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={onClose}>Cancel</WordAction>
          <FilledButton busy={saving} busyLabel="Refunding" onClick={() => void submit()}>
            Confirm Refund
          </FilledButton>
        </>
      }
    >
      <div data-testid="refund-dialog" className="flex flex-col gap-3">
        <div>
          <Line label="Paid" paise={invoice.paid_paise} />
          <Line label="Refundable" paise={invoice.remaining_paid_paise} />
        </div>
        <Field
          label="Amount (₹)"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <SelectField
          label="Method"
          value={method}
          onChange={(e) => setMethod(e.target.value as PaymentMethod)}
        >
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {METHOD_LABEL[m]}
            </option>
          ))}
        </SelectField>
        <Field
          label="Reason"
          maxLength={240}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <Field
          label="Reference (optional)"
          maxLength={80}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
        />
        {error ? <ErrorLine message={error} onDismiss={() => setError(null)} /> : null}
      </div>
    </Dialog>
  );
}
