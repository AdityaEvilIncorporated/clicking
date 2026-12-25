import { useState, type ReactNode } from 'react';
import { Choice, Field, WordAction, cn } from '@clinic-os/ui';
import {
  MAX_FEE_INR,
  cashCheck,
  parseRupees,
  rupees,
  splitCheck,
  type ChosenPayment,
} from './payment';
import type { CheckInPayment } from './types';

export interface PaymentOptions {
  defaultFeeInr: number;
  /** The clinic's money dock can save a fee paid part in cash and part by UPI. */
  takesSplit: boolean;
  /** What a visit already on record still owes, in rupees. The fee can't be changed then. */
  owedInr?: number | null;
}

/** The payment part of a front desk form: what was typed, and whether it can be saved. */
export function usePayment({ defaultFeeInr, takesSplit, owedInr = null }: PaymentOptions) {
  const [method, setMethod] = useState<CheckInPayment>('cash');
  const [feeText, setFeeText] = useState<string | null>(null);
  const [received, setReceived] = useState('');
  const [splitCash, setSplitCash] = useState('');
  const [splitUpi, setSplitUpi] = useState('');

  const feeValue = feeText ?? String(defaultFeeInr);
  const fee = owedInr ?? parseRupees(feeValue);
  const cash = method === 'cash' && fee !== null ? cashCheck(fee, received) : { back: 0, short: 0 };
  const feeError =
    owedInr === null && (fee === null || fee > MAX_FEE_INR)
      ? `Enter an amount up to ${rupees(MAX_FEE_INR)}`
      : '';
  const split = method === 'split' && fee !== null ? splitCheck(fee, splitCash, splitUpi) : null;
  const payError =
    cash === null
      ? 'Enter the cash received in rupees'
      : cash.short > 0
        ? `${rupees(cash.short)} short. ${
            takesSplit
              ? 'Took only a part of it? Choose Split or part.'
              : 'Take the full fee, or choose Pay later.'
          }`
        : (split?.problem ?? '');
  const staysDue = method === 'due' ? (fee ?? 0) : (split?.due ?? 0);

  const clearAmounts = () => {
    setReceived('');
    setSplitCash('');
    setSplitUpi('');
  };

  /** null while something typed can't be saved. */
  const ready =
    fee === null || feeError || cash === null || payError
      ? null
      : {
          chosen: {
            method,
            fee,
            back: cash.back,
            ...(split ? { paid: split.cash + split.upi } : {}),
          } satisfies ChosenPayment,
          request: {
            fee_status: method,
            // The server knows the fee of a visit on record.
            ...(owedInr === null ? { fee_amount_paise: fee * 100 } : {}),
            ...(split
              ? { fee_split: { cash_paise: split.cash * 100, upi_paise: split.upi * 100 } }
              : {}),
          },
        };

  return {
    ready,
    takesSplit,
    owedInr,
    method,
    fee,
    feeValue,
    feeError,
    received,
    splitCash,
    splitUpi,
    back: cash?.back ?? 0,
    payError,
    staysDue,
    setFeeText,
    setReceived,
    setSplitCash,
    setSplitUpi,
    choose: (next: CheckInPayment) => {
      setMethod(next);
      clearAmounts();
    },
    reset: () => {
      setMethod('cash');
      setFeeText(null);
      clearAmounts();
    },
  };
}

/** Fee, how it is paid, and the change to give back. */
export function PaymentFields({
  payment: p,
  heading,
}: {
  payment: ReturnType<typeof usePayment>;
  heading: ReactNode;
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-4">
        {heading}
        {p.owedInr === null ? (
          <Field
            label="Fee, ₹"
            inputMode="numeric"
            value={p.feeValue}
            onChange={(e) => p.setFeeText(e.target.value)}
            {...(p.feeError ? { error: p.feeError } : {})}
            className="flex w-36 flex-wrap items-center gap-x-3 [&>input]:w-20 [&>input]:text-right"
          />
        ) : (
          <span className="font-semibold text-soma-amber">{rupees(p.owedInr)} due</span>
        )}
      </div>
      <Choice
        label="How they pay"
        options={[
          { value: 'cash', label: 'Cash' },
          { value: 'upi', label: 'UPI' },
          // Not offered where it can't be saved: with no money dock on, or one that takes one method.
          ...(p.takesSplit || p.method === 'split'
            ? [{ value: 'split' as const, label: 'Split or part' }]
            : []),
          ...(p.owedInr === null ? [{ value: 'due' as const, label: 'Pay later' }] : []),
        ]}
        value={p.method}
        onChange={p.choose}
      />
      {p.method === 'split' && (
        <div className="flex gap-5">
          <Field
            label="Cash, ₹"
            inputMode="numeric"
            value={p.splitCash}
            onChange={(e) => p.setSplitCash(e.target.value)}
            className="flex-1"
          />
          <Field
            label="UPI, ₹"
            inputMode="numeric"
            value={p.splitUpi}
            onChange={(e) => p.setSplitUpi(e.target.value)}
            className="flex-1"
          />
        </div>
      )}
      {p.method === 'cash' && (
        <div className="flex items-end gap-4">
          <Field
            label="Cash received, ₹"
            inputMode="numeric"
            placeholder={p.fee === null ? '' : String(p.fee)}
            value={p.received}
            onChange={(e) => p.setReceived(e.target.value)}
            className="flex-1"
          />
          {[500, 1000]
            .filter((note) => p.fee !== null && note >= p.fee)
            .map((note) => (
              <WordAction key={note} onClick={() => p.setReceived(String(note))}>
                {rupees(note)}
              </WordAction>
            ))}
        </div>
      )}
      <p
        aria-live="polite"
        className={cn(
          'font-semibold empty:hidden',
          p.payError ? 'text-soma-red' : p.staysDue > 0 ? 'text-soma-amber' : 'text-soma-pen',
        )}
      >
        {p.payError ||
          (p.staysDue > 0
            ? `${rupees(p.staysDue)} stays due`
            : p.back > 0
              ? `Give back ${rupees(p.back)}`
              : '')}
      </p>
    </>
  );
}
