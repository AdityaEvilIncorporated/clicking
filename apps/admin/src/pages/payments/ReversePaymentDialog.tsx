import { useState, type FormEvent } from 'react';
import { Dialog, Field, FilledButton, WordAction } from '@clinic-os/ui';
import { reversePayment, type AdminPayment } from '../../lib/admin-api';
import { dayWords, METHOD_WORDS, rupees } from './words';

export interface ReversePaymentDialogProps {
  clinicId: string;
  payment: AdminPayment;
  onClose: () => void;
  onDone: (message: string) => void;
}

export function ReversePaymentDialog(props: ReversePaymentDialogProps) {
  const { clinicId, payment, onClose, onDone } = props;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) return setProblem('Say why it is wrong.');
    setBusy(true);
    setProblem(null);
    try {
      await reversePayment(clinicId, payment.id, reason.trim());
      onDone(`${rupees(payment.amount_paise)} reversed.`);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Unable to reverse the payment');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Reverse this payment"
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={onClose}>Cancel</WordAction>
          <FilledButton type="submit" form="reverse-form" busy={busy} busyLabel="Reversing">
            Reverse payment
          </FilledButton>
        </>
      }
    >
      <form id="reverse-form" className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
        <p>
          {rupees(payment.amount_paise)} by {METHOD_WORDS[payment.method]} on{' '}
          {dayWords(payment.paid_on)}. It stays in the list, marked reversed.
        </p>
        {(payment.method === 'autopay' || payment.method === 'online') && (
          <p>This does not send money back. Refund it in the Razorpay account first.</p>
        )}
        <Field
          label="Why"
          required
          maxLength={500}
          autoComplete="off"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {problem && (
          <p role="alert" className="font-semibold text-soma-red">
            {problem}
          </p>
        )}
      </form>
    </Dialog>
  );
}
