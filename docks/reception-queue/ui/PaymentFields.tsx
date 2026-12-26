import { useState, type ReactNode } from 'react';
import { Choice, Field, OnOff, WordAction, cn } from '@clinic-os/ui';
import {
  GST_SLAB_OPTIONS,
  MAX_FEE_INR,
  cashCheckPaise,
  computeReceptionBill,
  parseRupees,
  rupees,
  rupeesFromPaise,
  splitCheckPaise,
  type ChosenPayment,
} from './payment';
import type { BillingGstConfigDto, CheckInPayment } from './types';

export interface PaymentOptions {
  defaultFeeInr: number;
  /** The clinic's money dock can save a fee paid part in cash and part by UPI. */
  takesSplit: boolean;
  /** What a visit already on record still owes, in rupees. The fee can't be changed then. */
  owedInr?: number | null;
  /** Optional GST defaults from Billing (null when Billing is off). */
  billingGst?: BillingGstConfigDto | null;
  /** Whether GST can be toggled for this payment (defaults to true when billingGst is set and no bill exists). */
  canToggleGst?: boolean;
}

/** The payment part of a front desk form: what was typed, live GST breakdown, and whether it can be saved. */
export function usePayment({
  defaultFeeInr,
  takesSplit,
  owedInr = null,
  billingGst = null,
  canToggleGst,
}: PaymentOptions) {
  const [method, setMethod] = useState<CheckInPayment>('cash');
  const [feeText, setFeeText] = useState<string | null>(null);
  const [received, setReceived] = useState('');
  const [splitCash, setSplitCash] = useState('');
  const [splitUpi, setSplitUpi] = useState('');
  const [applyGstOverride, setApplyGstOverride] = useState<boolean | null>(null);
  const [gstBpsOverride, setGstBpsOverride] = useState<number | null>(null);

  const allowGst = Boolean(billingGst) && (canToggleGst ?? owedInr === null);
  const applyGst = allowGst && billingGst ? (applyGstOverride ?? billingGst.enabled) : false;
  const defaultSlabBps =
    billingGst && billingGst.defaultGstBps > 0 ? billingGst.defaultGstBps : 1800;
  const gstBps = allowGst && applyGst ? (gstBpsOverride ?? defaultSlabBps) : 0;

  const feeValue = feeText ?? String(defaultFeeInr);
  const fee = owedInr ?? parseRupees(feeValue);
  const breakdown =
    fee !== null
      ? computeReceptionBill(fee, applyGst, gstBps, billingGst?.gstMode ?? 'exclusive')
      : null;
  const totalPaise = breakdown?.totalPaise ?? null;

  const cash =
    method === 'cash' && totalPaise !== null
      ? cashCheckPaise(totalPaise, received)
      : { backPaise: 0, shortPaise: 0 };
  const feeError =
    owedInr === null && (fee === null || fee > MAX_FEE_INR)
      ? `Enter an amount up to ${rupees(MAX_FEE_INR)}`
      : '';
  const split =
    method === 'split' && totalPaise !== null
      ? splitCheckPaise(totalPaise, splitCash, splitUpi)
      : null;
  const payError =
    cash === null
      ? 'Enter the cash received in rupees'
      : cash.shortPaise > 0
        ? `${rupeesFromPaise(cash.shortPaise)} short. ${
            takesSplit
              ? 'Took only a part of it? Choose Split or part.'
              : 'Take the full fee, or choose Pay later.'
          }`
        : (split?.problem ?? '');
  const staysDuePaise = method === 'due' ? (totalPaise ?? 0) : (split?.duePaise ?? 0);

  const clearAmounts = () => {
    setReceived('');
    setSplitCash('');
    setSplitUpi('');
  };

  /** null while something typed can't be saved. */
  const ready =
    fee === null || totalPaise === null || feeError || cash === null || payError
      ? null
      : {
          chosen: {
            method,
            fee,
            back: cash.backPaise / 100,
            backPaise: cash.backPaise,
            totalPaise,
            gstPaise: breakdown?.gstPaise ?? 0,
            ...(allowGst ? { applyGst, gstBps } : {}),
            ...(split
              ? {
                  paid: (split.cashPaise + split.upiPaise) / 100,
                  paidPaise: split.cashPaise + split.upiPaise,
                }
              : {}),
          } satisfies ChosenPayment,
          request: {
            fee_status: method,
            // The server knows the fee of a visit on record.
            ...(owedInr === null ? { fee_amount_paise: fee * 100 } : {}),
            ...(split
              ? { fee_split: { cash_paise: split.cashPaise, upi_paise: split.upiPaise } }
              : {}),
            ...(allowGst ? { apply_gst: applyGst, ...(applyGst ? { gst_bps: gstBps } : {}) } : {}),
          },
        };

  return {
    ready,
    takesSplit,
    owedInr,
    billingGst,
    allowGst,
    applyGst,
    gstBps,
    breakdown,
    totalPaise,
    method,
    fee,
    feeValue,
    feeError,
    received,
    splitCash,
    splitUpi,
    backPaise: cash?.backPaise ?? 0,
    payError,
    staysDuePaise,
    setFeeText,
    setReceived,
    setSplitCash,
    setSplitUpi,
    setApplyGst: (next: boolean) => {
      setApplyGstOverride(next);
      clearAmounts();
    },
    setGstBps: (next: number) => {
      setGstBpsOverride(next);
      clearAmounts();
    },
    choose: (next: CheckInPayment) => {
      setMethod(next);
      clearAmounts();
    },
    reset: () => {
      setMethod('cash');
      setFeeText(null);
      setApplyGstOverride(null);
      setGstBpsOverride(null);
      clearAmounts();
    },
  };
}

/** Fee, optional GST, how it is paid, live auto-calculation breakdown, and change to give back. */
export function PaymentFields({
  payment: p,
  heading,
}: {
  payment: ReturnType<typeof usePayment>;
  heading: ReactNode;
}) {
  const totalInrLabel = p.totalPaise !== null ? String(p.totalPaise / 100) : '';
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
          <span className="font-semibold text-soma-amber">
            {rupeesFromPaise(Math.round(p.owedInr * 100))} due
          </span>
        )}
      </div>
      {p.allowGst && p.billingGst && (
        <div className="flex flex-col gap-1.5 border-b border-soma-row pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <OnOff label="Include GST" checked={p.applyGst} onChange={p.setApplyGst} />
            {p.applyGst && (
              <span className="text-soma-sm text-soma-muted">
                {p.billingGst.gstMode === 'inclusive' ? 'GST included in fee' : 'GST added to fee'}
              </span>
            )}
          </div>
          {p.applyGst && (
            <>
              <Choice
                label="GST rate"
                options={GST_SLAB_OPTIONS.map((opt) => ({
                  value: String(opt.bps),
                  label: opt.label,
                }))}
                value={String(p.gstBps)}
                onChange={(val) => p.setGstBps(Number(val))}
                className="flex items-center gap-3"
              />
              {p.breakdown && (
                <div
                  data-testid="reception-gst-breakdown"
                  className="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-soma-sm tabular-nums text-soma-muted"
                >
                  <span>
                    {p.breakdown.gstMode === 'inclusive' ? 'Taxable' : 'Fee'}{' '}
                    {rupeesFromPaise(p.breakdown.taxablePaise)}
                  </span>
                  <span>
                    CGST {rupeesFromPaise(p.breakdown.cgstPaise)} · SGST{' '}
                    {rupeesFromPaise(p.breakdown.sgstPaise)}
                  </span>
                  <span className="font-semibold text-soma-ink">
                    Total {rupeesFromPaise(p.breakdown.totalPaise)}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}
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
            inputMode="decimal"
            value={p.splitCash}
            onChange={(e) => p.setSplitCash(e.target.value)}
            className="flex-1"
          />
          <Field
            label="UPI, ₹"
            inputMode="decimal"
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
            inputMode="decimal"
            placeholder={totalInrLabel}
            value={p.received}
            onChange={(e) => p.setReceived(e.target.value)}
            className="flex-1"
          />
          {[500, 1000, 2000]
            .filter((note) => p.totalPaise !== null && note * 100 >= p.totalPaise)
            .slice(0, 2)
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
          p.payError ? 'text-soma-red' : p.staysDuePaise > 0 ? 'text-soma-amber' : 'text-soma-pen',
        )}
      >
        {p.payError ||
          (p.staysDuePaise > 0
            ? `${rupeesFromPaise(p.staysDuePaise)} stays due`
            : p.backPaise > 0
              ? `Give back ${rupeesFromPaise(p.backPaise)}`
              : '')}
      </p>
    </>
  );
}
