import { useState } from 'react';
import { formatInrFromPaise, parseRupeesToPaise } from '../api/schemas';
import type { DaySummaryDto } from './types';

const INPUT =
  'h-9 w-full px-2.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-mono text-body-sm tabular-nums';
const LABEL = 'flex flex-col gap-1 font-label text-label-sm text-light-on-surface-variant';

function Line({ label, paise, testId }: { label: string; paise: number | null; testId?: string }) {
  return (
    <div className="flex justify-between font-body text-body-sm tabular-nums">
      <span className="text-light-on-surface-variant">{label}</span>
      <span {...(testId ? { 'data-testid': testId } : {})} className="font-mono">
        {paise === null ? 'Not counted' : formatInrFromPaise(paise)}
      </span>
    </div>
  );
}

/** The cash count that closes the day, and what was counted once it is closed. */
export function DayClosePanel({
  summary,
  busy,
  onClose,
  onReopen,
}: {
  summary: DaySummaryDto;
  busy: boolean;
  onClose: (input: {
    opening_cash_paise: number;
    counted_cash_paise: number;
    seen_cash_paise: number;
    note: string | null;
  }) => void;
  onReopen: (reason: string) => void;
}) {
  const [opening, setOpening] = useState('');
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');

  const paidOut = summary.cash_paid_out_paise ?? 0;
  // What the day's money added to the drawer.
  const drawerPaise = summary.totals.cash_paise - paidOut;
  const openingPaise = parseRupeesToPaise(opening);
  const countedPaise = parseRupeesToPaise(counted);
  const expected = openingPaise === null ? null : openingPaise + drawerPaise;
  const difference = expected === null || countedPaise === null ? null : countedPaise - expected;
  const closed = summary.day_close;

  if (closed) {
    return (
      <section
        aria-label="Day close"
        className="max-w-md rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md flex flex-col gap-gutter-sm"
      >
        <h2 className="font-title text-title-md text-light-on-surface">Cash count</h2>
        <Line label="Opening cash" paise={closed.opening_cash_paise} />
        <Line label="Cash received" paise={closed.cash_received_paise} />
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
              className="h-9 px-3 rounded border border-light-outline-variant font-label text-label-sm disabled:opacity-50"
            >
              Reopen day
            </button>
          </div>
        ) : (
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Only an owner can reopen it.
          </p>
        )}
      </section>
    );
  }

  return (
    <form
      aria-label="Day close"
      className="max-w-md rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md flex flex-col gap-gutter-sm print:hidden"
      onSubmit={(e) => {
        e.preventDefault();
        if (openingPaise === null || countedPaise === null) return;
        onClose({
          opening_cash_paise: openingPaise,
          counted_cash_paise: countedPaise,
          seen_cash_paise: drawerPaise,
          note: note.trim() || null,
        });
      }}
    >
      <h2 className="font-title text-title-md text-light-on-surface">Count the cash</h2>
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
        className="self-start h-9 px-4 rounded bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover disabled:opacity-50 font-label text-label-sm"
      >
        Close Day
      </button>
    </form>
  );
}
