import { Field, FilledButton, useShowMore, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { formatInrFromPaise, parseRupeesToPaise } from '../api/schemas';
import { Line, shortDay } from './common';
import { METHOD_LABEL, METHODS } from './money';
import type { BillingSummaryDto } from './types';

/** The day's money by method, and every payment and refund behind it. */
export function DayMoney({ summary }: { summary: BillingSummaryDto }) {
  const moves = [
    ...summary.day_payments.map((p) => ({ ...p, sign: 1 })),
    ...summary.day_refunds.map((r) => ({ ...r, sign: -1 })),
  ];
  const { shown, hasMore, showMore } = useShowMore(moves);
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-soma-h2 font-semibold">Money on {shortDay(summary.date)}</h2>
      <table className="w-full border-separate border-spacing-0 text-right tabular-nums">
        <thead>
          <tr className="text-soma-sm text-soma-muted">
            <th scope="col" className="bg-soma-wash px-2 py-2 text-left font-normal">
              Method
            </th>
            {['Received', 'Refunded', 'Net'].map((h) => (
              <th key={h} scope="col" className="bg-soma-wash px-2 py-2 font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {([...METHODS, 'all'] as const).map((key) => {
            const t = summary.totals[key];
            return (
              <tr
                key={key}
                data-testid={`day-${key}`}
                className={key === 'all' ? 'font-semibold' : ''}
              >
                <th
                  scope="row"
                  className="border-b border-soma-row px-2 py-1.5 text-left font-[inherit]"
                >
                  {key === 'all' ? 'Total' : METHOD_LABEL[key]}
                </th>
                {[t.received_paise, t.refunded_paise, t.net_paise].map((paise, i) => (
                  <td key={i} className="border-b border-soma-row px-2 py-1.5">
                    {formatInrFromPaise(paise)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {moves.length > 0 ? (
        <div>
          <h3 className="pt-3 font-semibold">Payments and refunds</h3>
          <ul aria-label="Payments and refunds">
            {shown.map((m) => (
              <li
                key={`${m.sign}-${m.id}`}
                className="flex justify-between gap-4 border-b border-soma-row py-1.5 tabular-nums"
              >
                <span className="min-w-0 break-words">
                  {m.patient_name}, {m.invoice_number}, {METHOD_LABEL[m.method]}
                  {m.sign < 0 ? ' refund' : ''}
                  {m.invoice_date === summary.date ? '' : `, bill of ${shortDay(m.invoice_date)}`}
                </span>
                <span>{formatInrFromPaise(m.sign * m.amount_paise)}</span>
              </li>
            ))}
          </ul>
          {hasMore && <WordAction onClick={showMore}>Show 20 more</WordAction>}
        </div>
      ) : null}
    </div>
  );
}

/** The cash count that closes the day. */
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
  return (
    <section aria-label="Day close" className="flex flex-col gap-2">
      {closed ? (
        <>
          <h2 className="font-soma-head text-soma-title">Day closed</h2>
          <div>
            <Line label="Opening cash" paise={closed.opening_cash_paise} />
            <Line label="Cash received" paise={closed.cash_received_paise} />
            <Line label="Cash refunded" paise={closed.cash_refunded_paise} />
            <Line label="Cash paid out" paise={closed.cash_paid_out_paise ?? 0} />
            <Line label="Expected cash" paise={closed.expected_cash_paise} strong />
            <Line label="Counted cash" paise={closed.counted_cash_paise} />
            <Line label="Difference" paise={closed.difference_paise} testId="closed-difference" />
          </div>
          {closed.note ? <p>Note: {closed.note}</p> : null}
          {summary.can_reopen_day ? (
            <div className="flex flex-wrap items-end gap-4 print:hidden">
              <Field
                label="Reason to reopen"
                className="min-w-[10rem] flex-1"
                maxLength={240}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <WordAction disabled={busy || !reason.trim()} onClick={() => onReopen(reason.trim())}>
                Reopen day
              </WordAction>
            </div>
          ) : (
            <p className="text-soma-muted">Only an owner can reopen it.</p>
          )}
        </>
      ) : (
        <form
          className="flex flex-col gap-3 print:hidden"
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
          <h2 className="font-soma-head text-soma-title">Close the day</h2>
          <Field
            label="Opening cash (₹)"
            inputMode="decimal"
            value={opening}
            onChange={(e) => setOpening(e.target.value)}
          />
          <div>
            <Line label="Cash from patients, after refunds" paise={summary.totals.cash.net_paise} />
            <Line label="Cash paid out" paise={paidOut} testId="cash-paid-out" />
            {expected === null ? null : (
              <Line label="Expected cash" paise={expected} testId="expected-cash" strong />
            )}
          </div>
          <Field
            label="Counted cash (₹)"
            inputMode="decimal"
            value={counted}
            onChange={(e) => setCounted(e.target.value)}
          />
          {difference === null ? null : (
            <div className={difference < 0 ? 'text-soma-red' : ''}>
              <Line label="Difference" paise={difference} testId="cash-difference" />
            </div>
          )}
          {difference ? (
            <Field
              label="Why does it differ?"
              maxLength={240}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          ) : null}
          <FilledButton
            type="submit"
            disabled={busy || difference === null || (difference !== 0 && !note.trim())}
          >
            Close day
          </FilledButton>
        </form>
      )}
    </section>
  );
}
