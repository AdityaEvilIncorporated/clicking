import { useState, type FormEvent } from 'react';
import { Dialog, Field, FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import { recordPayment, type PaymentMethod } from '../../lib/admin-api';
import { MANUAL_METHOD_WORDS, rupees, todayInIndia, toPaise } from './words';

export interface RecordPaymentDialogProps {
  clinicId: string;
  onClose: () => void;
  onDone: (message: string) => void;
}

/** Mounted only while open, so every opening starts empty with its own entry id. */
export function RecordPaymentDialog({ clinicId, onClose, onDone }: RecordPaymentDialogProps) {
  const [id] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState('');
  const [paidOn, setPaidOn] = useState(todayInIndia);
  const [method, setMethod] = useState<PaymentMethod | ''>('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const paise = toPaise(amount);
    if (paise === null) return setProblem('Enter the amount in rupees, for example 1499.');
    if (!method) return setProblem('Choose how it was paid.');
    setBusy(true);
    setProblem(null);
    try {
      await recordPayment(clinicId, {
        id,
        amount_paise: paise,
        paid_on: paidOn,
        method,
        reference: reference.trim() || null,
        note: note.trim() || null,
      });
      onDone(`${rupees(paise)} recorded. The clinic’s owner gets a bill for it.`);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Unable to save the payment');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Record a payment"
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={onClose}>Cancel</WordAction>
          <FilledButton type="submit" form="payment-form" busy={busy} busyLabel="Saving">
            Save payment
          </FilledButton>
        </>
      }
    >
      <form id="payment-form" className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
        <Field
          label="Amount, ₹"
          inputMode="decimal"
          autoComplete="off"
          required
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Field
          label="Date paid"
          type="date"
          required
          max={todayInIndia()}
          value={paidOn}
          onChange={(e) => setPaidOn(e.target.value)}
        />
        <SelectField
          label="Method"
          value={method}
          onChange={(e) => setMethod(e.target.value as PaymentMethod | '')}
        >
          <option value="">Choose</option>
          {Object.entries(MANUAL_METHOD_WORDS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </SelectField>
        <Field
          label="Reference, if any"
          maxLength={100}
          autoComplete="off"
          value={reference}
          onChange={(e) => setReference(e.target.value)}
        />
        <Field
          label="Note, if any"
          maxLength={500}
          autoComplete="off"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <p className="text-soma-muted">
          The clinic’s owner gets a bill by email. The reference is on it, the note is not.
        </p>
        {problem && (
          <p role="alert" className="font-semibold text-soma-red">
            {problem}
          </p>
        )}
      </form>
    </Dialog>
  );
}
