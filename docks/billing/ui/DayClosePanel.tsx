import { useState } from 'react';
import { formatInrFromPaise, parseRupeesToPaise } from '../api/schemas';
import { METHOD_LABEL, METHODS } from './money';
import type { BillingSummaryDto } from './types';

const INPUT =
  'h-9 w-full px-2.5 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm tabular-nums';
const LABEL = 'flex flex-col gap-1 font-label text-label-sm text-light-on-surface-variant';
const PRIMARY =
  'min-h-[36px] px-gutter-md rounded bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-sm disabled:opacity-50';

function Line({ label, paise, testId }: { label: string; paise: number; testId?: string }) {
  return (
    <div className="flex justify-between font-body text-body-sm tabular-nums">
      <span className="text-light-on-surface-variant">{label}</span>
      <span {...(testId ? { 'data-testid': testId } : {})} className="font-mono">
        {formatInrFromPaise(paise)}
      </span>
    </div>
  );
}

/** The day's money by method, and the cash count that closes the day. */
export function DayClosePanel({
  summary,
  busy,
  onClose,
  onReopen,
}: {
  summary: BillingSummaryDto;
  busy: boolean;
  onClose: (input: {
    opening_cash_paise: number;
    counted_cash_paise: number;
    seen_net_cash_paise: number;
    note: string | null;
  }) => void;
  onReopen: (reason: string) => void;
}) {
  const [opening, setOpening] = useState('');
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');

  const paidOut = summary.cash_paid_out_paise ?? 0;
  // What today's money added to the drawer.
  const drawerPaise = summary.totals.cash.net_paise - paidOut;
  const openingPaise = parseRupeesToPaise(opening);
  const countedPaise = parseRupeesToPaise(counted);
  const expected = openingPaise === null ? null : openingPaise + drawerPaise;
  const difference = expected === null || countedPaise === null ? null : countedPaise - expected;
  const closed = summary.day_close;
  const older = [
    ...summary.day_payments.map((p) => ({ ...p, sign: 1 })),
    ...summary.day_refunds.map((r) => ({ ...r, sign: -1 })),
  ].filter((m) => m.invoice_date !== summary.date);

  return (
    <section
      aria-label="Day close"
      className="grid md:grid-cols-2 gap-gutter-lg bg-light-surface border border-light-outline-variant rounded-lg p-gutter-md"
    >
      <div className="flex flex-col gap-gutter-sm">
        <h2 className="font-title text-title-md text-light-on-surface">Money on {summary.date}</h2>
        <table className="w-full text-right font-body text-body-sm tabular-nums">
          <thead>
            <tr className="font-label text-label-sm text-light-on-surface-variant border-b border-light-outline-variant">
              <th className="py-2 text-left">Method</th>
              <th className="py-2">Received</th>
              <th className="py-2">Refunded</th>
              <th className="py-2">Net</th>
            </tr>
          </thead>
          <tbody>
            {([...METHODS, 'all'] as const).map((key) => {
              const t = summary.totals[key];
              return (
                <tr
                  key={key}
                  data-testid={`day-${key}`}
                  className={
                    key === 'all' ? 'font-semibold border-t border-light-outline-variant' : ''
                  }
                >
                  <td className="py-1.5 text-left">
                    {key === 'all' ? 'Total' : METHOD_LABEL[key]}
                  </td>
                  <td className="py-1.5 font-mono">{formatInrFromPaise(t.received_paise)}</td>
                  <td className="py-1.5 font-mono">{formatInrFromPaise(t.refunded_paise)}</td>
                  <td className="py-1.5 font-mono">{formatInrFromPaise(t.net_paise)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {older.length > 0 ? (
          <div>
            <h3 className="font-label text-label-sm text-light-on-surface-variant">
              Included above, for bills of other days
            </h3>
            <ul className="mt-1 flex flex-col gap-1 font-body text-body-sm tabular-nums">
              {older.map((m) => (
                <li key={m.id} className="flex justify-between gap-2">
                  <span>
                    {m.invoice_number}, {m.patient_name}, {METHOD_LABEL[m.method]}
                    {m.sign < 0 ? ' refund' : ''}
                  </span>
                  <span className="font-mono">{formatInrFromPaise(m.sign * m.amount_paise)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      {closed ? (
        <div className="flex flex-col gap-gutter-sm">
          <h2 className="font-title text-title-md text-light-on-surface">Day closed</h2>
          <Line label="Opening cash" paise={closed.opening_cash_paise} />
          <Line label="Cash received" paise={closed.cash_received_paise} />
          <Line label="Cash refunded" paise={closed.cash_refunded_paise} />
          <Line label="Cash paid out" paise={closed.cash_paid_out_paise ?? 0} />
          <Line label="Expected cash" paise={closed.expected_cash_paise} />
          <Line label="Counted cash" paise={closed.counted_cash_paise} />
          <Line label="Difference" paise={closed.difference_paise} testId="closed-difference" />
          {closed.note ? <p className="font-body text-body-sm">Note: {closed.note}</p> : null}
          {summary.can_reopen_day ? (
            <div className="flex items-end gap-2 print:hidden">
              <label className={`${LABEL} flex-1`}>
                Reason to reopen
                <input
                  type="text"
                  maxLength={240}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className={INPUT}
                />
              </label>
              <button
                type="button"
                disabled={busy || !reason.trim()}
                onClick={() => onReopen(reason.trim())}
                className="min-h-[36px] px-gutter-md rounded border border-light-outline-variant font-label text-label-sm disabled:opacity-50"
              >
                Reopen day
              </button>
            </div>
          ) : (
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Only an owner can reopen it.
            </p>
          )}
        </div>
      ) : (
        <form
          className="flex flex-col gap-gutter-sm print:hidden"
          onSubmit={(e) => {
            e.preventDefault();
            if (openingPaise === null || countedPaise === null) return;
            onClose({
              opening_cash_paise: openingPaise,
              counted_cash_paise: countedPaise,
              seen_net_cash_paise: drawerPaise,
              note: note.trim() || null,
            });
          }}
        >
          <h2 className="font-title text-title-md text-light-on-surface">Close the day</h2>
          <div className="grid grid-cols-2 gap-gutter-sm">
            <label className={LABEL}>
              Opening cash (₹)
              <input
                type="text"
                inputMode="decimal"
                value={opening}
                onChange={(e) => setOpening(e.target.value)}
                className={INPUT}
              />
            </label>
            <label className={LABEL}>
              Counted cash (₹)
              <input
                type="text"
                inputMode="decimal"
                value={counted}
                onChange={(e) => setCounted(e.target.value)}
                className={INPUT}
              />
            </label>
          </div>
          <Line label="Cash paid out" paise={paidOut} testId="cash-paid-out" />
          {expected === null ? null : (
            <Line label="Expected cash" paise={expected} testId="expected-cash" />
          )}
          {difference === null ? null : (
            <Line label="Difference" paise={difference} testId="cash-difference" />
          )}
          {difference ? (
            <label className={LABEL}>
              Why does it differ?
              <input
                type="text"
                maxLength={240}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className={INPUT}
              />
            </label>
          ) : null}
          <button
            type="submit"
            disabled={busy || difference === null || (difference !== 0 && !note.trim())}
            className={`${PRIMARY} self-start`}
          >
            Close day
          </button>
        </form>
      )}
    </section>
  );
}
