import { Dialog, Field, FilledButton, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { formatInrFromPaise } from '../api/schemas';
import { writeOffInvoice } from './api-client';
import { ErrorLine } from './common';
import { errorText } from './money';
import type { BillingInvoiceDto } from './types';

/** The owner decides that what is due on a bill will not be asked for any more. */
export function WriteOffDialog({
  invoice,
  onClose,
  onWrittenOff,
}: {
  invoice: BillingInvoiceDto;
  onClose: () => void;
  onWrittenOff: () => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!reason.trim()) {
      setError('Write a reason');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await writeOffInvoice(invoice.id, {
        reason: reason.trim(),
        expected_due_paise: invoice.due_paise,
      });
      await onWrittenOff();
    } catch (err) {
      setError(errorText(err, 'This was not saved. Try again.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      title={`Write off ${formatInrFromPaise(invoice.due_paise)}, ${invoice.patient_name}`}
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={onClose}>Keep it due</WordAction>
          <FilledButton busy={saving} busyLabel="Saving" onClick={() => void submit()}>
            Write off
          </FilledButton>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p>The bill stays in the list, but nobody asks for this money again. It can’t be undone.</p>
        <Field
          label="Reason"
          maxLength={240}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {error ? <ErrorLine message={error} onDismiss={() => setError(null)} /> : null}
      </div>
    </Dialog>
  );
}
