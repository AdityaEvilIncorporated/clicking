import { Field, FilledButton, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { formatInrFromPaise, parseRupeesToPaise } from '../api/schemas';
import type { DaySummaryDto } from './types';

function Line({ label, paise, testId }: { label: string; paise: number | null; testId?: string }) {
  return (
    <div className="flex justify-between gap-3 py-1 tabular-nums">
      <span>{label}</span>
      <span {...(testId ? { 'data-testid': testId } : {})}>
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
      <section aria-label="Day close" className="flex max-w-md flex-col gap-2">
        <h2 className="text-soma-h2 font-semibold">Cash count</h2>
        <div>
          <Line label="Opening cash" paise={closed.opening_cash_paise} />
          <Line label="Cash received" paise={closed.cash_received_paise} />
          <Line label="Cash paid out" paise={closed.cash_paid_out_paise ?? 0} />
          <Line label="Expected cash" paise={closed.expected_cash_paise} />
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
      </section>
    );
  }

  return (
    <form
      aria-label="Day close"
      className="flex max-w-md flex-col gap-3 print:hidden"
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
      <h2 className="text-soma-h2 font-semibold">Count the cash</h2>
      <Field
        label="Opening cash (₹)"
        inputMode="decimal"
        value={opening}
        onChange={(e) => setOpening(e.target.value)}
      />
      <div>
        <Line label="Cash paid out" paise={paidOut} testId="cash-paid-out" />
        {expected === null ? null : (
          <Line label="Expected cash" paise={expected} testId="expected-cash" />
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
        Close Day
      </FilledButton>
    </form>
  );
}
