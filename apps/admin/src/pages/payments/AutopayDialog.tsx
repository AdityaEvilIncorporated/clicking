import { useState, type FormEvent } from 'react';
import { Dialog, Field, FilledButton, SelectField, WordAction } from '@clinic-os/ui';
import {
  changeAutopayAmount,
  proposeAutopay,
  type AdminAutopay,
  type AdminClinicAutopay,
  type AutopayPeriod,
} from '../../lib/admin-api';
import {
  AUTOPAY_PERIOD_WORDS,
  daysFromToday,
  PIN_FREE_PAISE,
  rupees,
  sentWords,
  toPaise,
} from './words';

const MONTHS: Record<AutopayPeriod, number> = {
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
};

/** The longest shorter period whose charge needs no approval of its own. */
function shorterPeriod(paise: number, period: AutopayPeriod) {
  return (['half_yearly', 'quarterly', 'monthly'] as const)
    .filter((p) => MONTHS[p] < MONTHS[period])
    .map((p) => ({ period: p, paise: Math.ceil((paise * MONTHS[p]) / MONTHS[period]) }))
    .find((x) => x.paise <= PIN_FREE_PAISE);
}

export interface AutopayDialogProps {
  clinicId: string;
  /** The terms in use, to change them. null = new. */
  current: AdminAutopay | null;
  /** Waiting terms that need a new date: the form starts from them. */
  redo?: AdminAutopay | null;
  /** The clinic sees new terms only once real money is on. */
  held?: boolean;
  deal: AdminClinicAutopay['deal'];
  onClose: () => void;
  onDone: (message: string) => void;
}

const inRupees = (paise: number | undefined) => (paise ? String(paise / 100) : '');

/** Mounted only while open. */
export function AutopayDialog(props: AutopayDialogProps) {
  const { clinicId, current, redo = null, held = false, deal, onClose, onDone } = props;
  const start = redo ?? current ?? deal;
  // The next period without a charge, also when terms in use are being changed.
  const [firstDefault] = useState(() => deal?.first_charge_on ?? daysFromToday(3));
  const [amount, setAmount] = useState(inRupees(start?.amount_paise));
  const [max, setMax] = useState(inRupees(start?.max_paise));
  const [period, setPeriod] = useState<AutopayPeriod>(start?.billing_period ?? 'monthly');
  const [firstOn, setFirstOn] = useState(firstDefault);
  const [endsOn, setEndsOn] = useState((redo ?? current)?.ends_on ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const amountPaise = toPaise(amount);
  const maxPaise = toPaise(max);
  const highest = Math.max(amountPaise ?? 0, maxPaise ?? 0);
  const shorter = amountPaise ? shorterPeriod(amountPaise, period) : undefined;
  // Another amount within what the clinic approved, and nothing else.
  const amountOnly =
    !redo &&
    current !== null &&
    amountPaise !== null &&
    amountPaise <= current.max_paise &&
    maxPaise === current.max_paise &&
    period === current.billing_period &&
    firstOn === firstDefault &&
    endsOn === (current.ends_on ?? '');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (amountPaise === null || maxPaise === null) {
      return setProblem('Enter both amounts in rupees, for example 1499.');
    }
    if (maxPaise < amountPaise) {
      return setProblem('The most per charge can’t be less than the amount.');
    }
    if (!firstOn) return setProblem('Choose the first charge date.');
    if (endsOn && endsOn < firstOn) return setProblem('The end can’t be before the first charge.');
    setBusy(true);
    setProblem(null);
    try {
      if (amountOnly) {
        await changeAutopayAmount(clinicId, current.id, amountPaise);
        onDone(`Autopay is now ${rupees(amountPaise)}.`);
      } else {
        await proposeAutopay(clinicId, {
          amount_paise: amountPaise,
          max_paise: maxPaise,
          billing_period: period,
          first_charge_on: firstOn,
          ends_on: endsOn || null,
        });
        onDone(sentWords(held));
      }
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Unable to save autopay');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={current ? 'Change autopay' : 'Set up autopay'}
      onClose={onClose}
      actions={
        <>
          <WordAction onClick={onClose}>Cancel</WordAction>
          <FilledButton type="submit" form="autopay-form" busy={busy} busyLabel="Saving">
            {amountOnly ? 'Save amount' : 'Send for approval'}
          </FilledButton>
        </>
      }
    >
      <form
        id="autopay-form"
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => void submit(e)}
      >
        <Field
          label="Amount, ₹"
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Field
          label="The most per charge, ₹"
          inputMode="decimal"
          autoComplete="off"
          value={max}
          onChange={(e) => setMax(e.target.value)}
        />
        <SelectField
          label="How often"
          value={period}
          onChange={(e) => setPeriod(e.target.value as AutopayPeriod)}
        >
          {Object.entries(AUTOPAY_PERIOD_WORDS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </SelectField>
        <Field
          label={current ? 'First charge on the new terms' : 'First charge'}
          type="date"
          min={firstDefault}
          value={firstOn}
          onChange={(e) => setFirstOn(e.target.value)}
        />
        <Field
          label="Ends on, if ever"
          type="date"
          min={firstOn}
          value={endsOn}
          onChange={(e) => setEndsOn(e.target.value)}
        />
        {highest > PIN_FREE_PAISE && (
          <p role="status" className="text-soma-amber">
            The clinic must approve each charge above ₹15,000 in its UPI app.
            {shorter &&
              amountPaise !== null &&
              amountPaise > PIN_FREE_PAISE &&
              ` ${rupees(shorter.paise)} ${AUTOPAY_PERIOD_WORDS[shorter.period].toLowerCase()} avoids that.`}
          </p>
        )}
        <p className="text-soma-muted">
          {amountOnly
            ? 'The clinic already approved up to this much.'
            : current
              ? 'The clinic must approve this. The old terms stay until it does.'
              : 'Nothing is charged until the clinic approves.'}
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
