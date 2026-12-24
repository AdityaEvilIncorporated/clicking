import { ClinicalToast, OfflineHairlineBar } from '@clinic-os/ui';
import {
  Banknote,
  CheckCircle2,
  Clock,
  IndianRupee,
  Printer,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { formatInrFromPaise, parseRupeesToPaise, todayIstDate } from '../api/schemas';
import {
  cancelCashOut,
  closeDayTally,
  errorText,
  fetchDaySummary,
  recordCashOut,
  recordFeeEntry,
  reopenDayTally,
} from './api-client';
import { CashOutPanel } from './CashOutPanel';
import { DayClosePanel } from './DayClosePanel';
import { FeeTallySkeleton } from './Skeleton';
import type { DaySummaryDto, FeeStatus } from './types';

export interface FeeTallyPageProps {
  clinicName?: string;
  initialSummary?: DaySummaryDto;
  skipInitialFetch?: boolean;
}

function emptySummary(date: string): DaySummaryDto {
  return {
    ok: true,
    date,
    default_fee_paise: 50_000,
    totals: {
      total_paise: 0,
      cash_paise: 0,
      upi_paise: 0,
      pending_paise: 0,
      paid_count: 0,
      cash_count: 0,
      upi_count: 0,
      unpaid_count: 0,
    },
    entries: [],
    unpaid: [],
    day_closed: false,
    closed_at: null,
    day_close: null,
    can_reopen_day: false,
    billing_active: false,
  };
}

function formatTimeIst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function FeeTallyPage({
  clinicName = 'Clinic OS',
  initialSummary,
  skipInitialFetch = false,
}: FeeTallyPageProps) {
  const [selectedDate, setSelectedDate] = useState<string>(initialSummary?.date ?? todayIstDate());
  const [summary, setSummary] = useState<DaySummaryDto>(
    initialSummary ?? emptySummary(selectedDate),
  );
  const [loading, setLoading] = useState<boolean>(!initialSummary && !skipInitialFetch);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingDay, setSavingDay] = useState<boolean>(false);
  const [amountDrafts, setAmountDrafts] = useState<Record<string, string>>({});
  const [cashDrafts, setCashDrafts] = useState<Record<string, string>>({});
  const [upiRefDrafts, setUpiRefDrafts] = useState<Record<string, string>>({});
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? !navigator.onLine
      : false,
  );

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  }, []);

  const loadSummary = useCallback(async (date: string) => {
    try {
      const next = await fetchDaySummary(date);
      setSummary(next);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(errorText(err, 'The day could not be loaded. Try again.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (skipInitialFetch) return;
    void loadSummary(selectedDate);
  }, [loadSummary, selectedDate, skipInitialFetch]);

  const handleRecordFee = async (
    encounterId: string,
    status: FeeStatus,
    fallbackPaise: number,
    seenStatus: FeeStatus,
  ) => {
    const raw = amountDrafts[encounterId]?.trim();
    const amountPaise = raw ? parseRupeesToPaise(raw) : fallbackPaise;
    if (amountPaise === null) {
      setErrorMsg('Type the fee in rupees, like 500');
      return;
    }
    const cashRaw = cashDrafts[encounterId]?.trim();
    if (status === 'cash' && cashRaw) {
      const received = parseRupeesToPaise(cashRaw);
      if (received === null || received < amountPaise) {
        setErrorMsg('The cash received is less than the fee');
        return;
      }
    }
    const upiRef = (upiRefDrafts[encounterId] ?? '').trim();

    setBusyId(encounterId);
    setErrorMsg(null);
    try {
      await recordFeeEntry({
        encounter_id: encounterId,
        fee_status: status,
        amount_paise: amountPaise,
        seen_status: seenStatus,
        ...(status === 'upi' && upiRef ? { upi_reference: upiRef } : {}),
      });
      await loadSummary(selectedDate);
      showToast(
        status === 'due'
          ? 'Marked visit as due'
          : `Recorded ${status.toUpperCase()} ${formatInrFromPaise(amountPaise)}`,
      );
    } catch (err) {
      // Reload first: the usual reason is that someone else changed this visit.
      await loadSummary(selectedDate);
      setErrorMsg(errorText(err, 'The fee was not saved. Try again.'));
    } finally {
      setBusyId(null);
    }
  };

  /** Returns whether it was saved. */
  const handleDay = async (save: () => Promise<unknown>, done: string): Promise<boolean> => {
    setSavingDay(true);
    setErrorMsg(null);
    try {
      await save();
      await loadSummary(selectedDate);
      showToast(done);
      return true;
    } catch (err) {
      await loadSummary(selectedDate);
      setErrorMsg(errorText(err, 'This was not saved. Try again.'));
      return false;
    } finally {
      setSavingDay(false);
    }
  };

  const handlePrint = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  if (loading) {
    return (
      <section data-dock-page="fee-tally" className="min-h-screen bg-light-background p-gutter-xl">
        <FeeTallySkeleton />
      </section>
    );
  }

  return (
    <section
      data-dock-page="fee-tally"
      className="min-h-screen bg-light-background text-light-on-background flex flex-col"
    >
      <OfflineHairlineBar offline={isOffline} />
      <ClinicalToast
        visible={Boolean(toastMsg)}
        {...(toastMsg ? { message: toastMsg } : {})}
        onDismiss={() => setToastMsg(null)}
      />

      <div className="max-w-[1320px] w-full mx-auto px-gutter-xl py-gutter-lg flex flex-col gap-gutter-lg">
        {/* Header bar */}
        <header className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant pb-gutter-md">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-gutter-sm">
              <IndianRupee className="w-5 h-5 text-clinical-teal" aria-hidden="true" />
              <h1 className="font-headline text-headline-md text-light-on-surface">
                Billing &amp; Day Close
              </h1>
              {summary.day_closed ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container font-label text-label-sm whitespace-nowrap">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Day Closed
                </span>
              ) : null}
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {clinicName} · Daily Cash/UPI tally for {summary.date}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-gutter-sm print:hidden">
            <label className="flex items-center gap-2 text-label-sm text-light-on-surface-variant">
              <span className="whitespace-nowrap">Date</span>
              <input
                type="date"
                aria-label="Billing date"
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) setSelectedDate(e.target.value);
                }}
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-mono text-body-sm"
              />
            </label>

            <button
              type="button"
              onClick={() => void loadSummary(selectedDate)}
              className="h-9 px-3 rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container text-light-on-surface font-label text-label-sm inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-state-change"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
              Refresh
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="h-9 px-3 rounded border border-light-outline-variant bg-light-surface hover:bg-light-surface-container text-light-on-surface font-label text-label-sm inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-state-change"
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              Print Summary
            </button>
          </div>
        </header>

        {errorMsg ? (
          <div
            role="alert"
            className="rounded border border-light-error bg-light-error-container text-light-on-error-container px-4 py-2.5 font-body text-body-sm"
          >
            {errorMsg}
          </div>
        ) : null}

        {summary.billing_active ? (
          <p className="font-body text-body-md text-light-on-surface">
            Payments are taken in{' '}
            <a href="/billing" className="text-clinical-teal underline">
              Billing
            </a>
            . Only fees taken here before are shown.
          </p>
        ) : null}

        {/* A6 Minimalist Top Summary Strip */}
        <section
          aria-label="Day totals by payment mode"
          className="grid grid-cols-2 lg:grid-cols-4 gap-gutter-md"
        >
          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md">
            <p className="font-label text-label-sm text-light-on-surface-variant">
              Total Collected
            </p>
            <p
              data-testid="total-collected"
              className="mt-1 font-mono text-headline-md text-light-on-surface tabular-nums whitespace-nowrap"
            >
              {formatInrFromPaise(summary.totals.total_paise)}
            </p>
            <p className="mt-1 font-body text-body-sm text-light-on-surface-variant tabular-nums">
              {summary.totals.paid_count} paid visits
            </p>
          </div>

          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md">
            <div className="flex items-center justify-between">
              <p className="font-label text-label-sm text-light-on-surface-variant">Cash</p>
              <Banknote className="w-4 h-4 text-clinical-teal" aria-hidden="true" />
            </div>
            <p
              data-testid="cash-total"
              className="mt-1 font-mono text-headline-md text-light-on-surface tabular-nums whitespace-nowrap"
            >
              {formatInrFromPaise(summary.totals.cash_paise)}
            </p>
            <p className="mt-1 font-body text-body-sm text-light-on-surface-variant tabular-nums">
              {summary.totals.cash_count} cash receipts
            </p>
          </div>

          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md">
            <div className="flex items-center justify-between">
              <p className="font-label text-label-sm text-light-on-surface-variant">UPI</p>
              <Smartphone className="w-4 h-4 text-clinical-teal" aria-hidden="true" />
            </div>
            <p
              data-testid="upi-total"
              className="mt-1 font-mono text-headline-md text-light-on-surface tabular-nums whitespace-nowrap"
            >
              {formatInrFromPaise(summary.totals.upi_paise)}
            </p>
            <p className="mt-1 font-body text-body-sm text-light-on-surface-variant tabular-nums">
              {summary.totals.upi_count} UPI transfers
            </p>
          </div>

          <div className="rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md">
            <div className="flex items-center justify-between">
              <p className="font-label text-label-sm text-light-on-surface-variant">Pending</p>
              <Clock className="w-4 h-4 text-amber-600" aria-hidden="true" />
            </div>
            <p
              data-testid="pending-total"
              className="mt-1 font-mono text-headline-md text-light-on-surface tabular-nums whitespace-nowrap"
            >
              {formatInrFromPaise(summary.totals.pending_paise)}
            </p>
            <p className="mt-1 font-body text-body-sm text-light-on-surface-variant tabular-nums">
              {summary.totals.unpaid_count} unpaid visits
            </p>
          </div>
        </section>

        {/* Main 2-column workspace: Unpaid Visits + Collection Ledger */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-start">
          {/* Unpaid / Due list */}
          <section
            aria-label="Unpaid visits"
            className="lg:col-span-5 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md flex flex-col gap-gutter-md print:col-span-12"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-title text-title-md text-light-on-surface">
                Unpaid Visits ({summary.unpaid.length})
              </h2>
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Collect at desk
              </span>
            </div>

            {summary.unpaid.length === 0 ? (
              <p className="py-6 text-center font-body text-body-sm text-light-on-surface-variant">
                {summary.billing_active
                  ? 'Billing shows what is due.'
                  : `All checked-in visits for ${summary.date} are settled.`}
              </p>
            ) : (
              <ul className="flex flex-col gap-gutter-sm">
                {summary.unpaid.map((visit) => {
                  const defaultInr = String(visit.expected_amount_paise / 100);
                  const amountVal = amountDrafts[visit.encounter_id] ?? defaultInr;
                  const refVal = upiRefDrafts[visit.encounter_id] ?? '';
                  const isBusy = busyId === visit.encounter_id || summary.day_closed;
                  const cashVal = cashDrafts[visit.encounter_id] ?? '';
                  const feePaise = parseRupeesToPaise(amountVal);
                  const receivedPaise = parseRupeesToPaise(cashVal);
                  const change =
                    feePaise === null || receivedPaise === null ? null : receivedPaise - feePaise;
                  return (
                    <li
                      key={visit.encounter_id}
                      data-testid={`unpaid-row-${visit.encounter_id}`}
                      className="rounded border border-light-outline-variant bg-light-background p-gutter-sm flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-label-sm px-1.5 py-0.5 rounded bg-light-surface-container text-light-on-surface tabular-nums">
                              #{visit.token_number}
                            </span>
                            <span className="font-title text-body-md text-light-on-surface truncate">
                              {visit.patient_name}
                            </span>
                          </div>
                          <p className="font-mono text-label-sm text-light-on-surface-variant mt-0.5">
                            {visit.patient_phone}
                          </p>
                        </div>
                        <span className="font-mono text-label-sm text-amber-700 bg-amber-50 px-2 py-0.5 rounded whitespace-nowrap">
                          Due
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 print:hidden">
                        <label className="flex items-center gap-1 text-label-sm text-light-on-surface-variant">
                          <span>₹</span>
                          <input
                            type="number"
                            min={0}
                            step={50}
                            aria-label={`Fee amount for ${visit.patient_name}`}
                            value={amountVal}
                            onChange={(e) =>
                              setAmountDrafts((prev) => ({
                                ...prev,
                                [visit.encounter_id]: e.target.value,
                              }))
                            }
                            className="w-20 h-8 px-2 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-mono text-body-sm tabular-nums"
                          />
                        </label>

                        <label className="flex items-center gap-1 text-label-sm text-light-on-surface-variant whitespace-nowrap">
                          <span>Cash received ₹</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`Cash received from ${visit.patient_name}`}
                            value={cashVal}
                            onChange={(e) =>
                              setCashDrafts((prev) => ({
                                ...prev,
                                [visit.encounter_id]: e.target.value,
                              }))
                            }
                            className="w-20 h-8 px-2 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-mono text-body-sm tabular-nums"
                          />
                        </label>
                        <span
                          data-testid={`change-${visit.encounter_id}`}
                          aria-live="polite"
                          className="font-title text-body-md text-light-on-surface tabular-nums"
                        >
                          {change === null
                            ? ''
                            : change < 0
                              ? `${formatInrFromPaise(-change)} short`
                              : `Give back ${formatInrFromPaise(change)}`}
                        </span>

                        <input
                          type="text"
                          placeholder="UPI ref (optional)"
                          aria-label={`UPI reference for ${visit.patient_name}`}
                          value={refVal}
                          onChange={(e) =>
                            setUpiRefDrafts((prev) => ({
                              ...prev,
                              [visit.encounter_id]: e.target.value,
                            }))
                          }
                          className="flex-1 min-w-[110px] h-8 px-2 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-body text-body-sm"
                        />

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleRecordFee(
                              visit.encounter_id,
                              'cash',
                              visit.expected_amount_paise,
                              'due',
                            )
                          }
                          className="h-8 px-2.5 rounded bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover disabled:opacity-50 font-label text-label-sm whitespace-nowrap transition-colors duration-state-change"
                        >
                          Cash
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void handleRecordFee(
                              visit.encounter_id,
                              'upi',
                              visit.expected_amount_paise,
                              'due',
                            )
                          }
                          className="h-8 px-2.5 rounded border border-clinical-teal text-clinical-teal hover:bg-light-primary-container disabled:opacity-50 font-label text-label-sm whitespace-nowrap transition-colors duration-state-change"
                        >
                          UPI
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Daily Collection Ledger */}
          <section
            aria-label="Daily collection ledger"
            className="lg:col-span-7 rounded-lg border border-light-outline-variant bg-light-surface p-gutter-md flex flex-col gap-gutter-md print:col-span-12"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-title text-title-md text-light-on-surface">
                Collection Ledger ({summary.entries.length})
              </h2>
              {summary.closed_at ? (
                <span className="font-mono text-label-sm text-light-on-surface-variant">
                  Closed at {formatTimeIst(summary.closed_at)} IST
                </span>
              ) : null}
            </div>

            {summary.entries.length === 0 ? (
              <p className="py-6 text-center font-body text-body-sm text-light-on-surface-variant">
                No fees recorded yet for {summary.date}.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                      <th className="py-2 pr-3">Token</th>
                      <th className="py-2 pr-3">Patient</th>
                      <th className="py-2 pr-3">Receipt</th>
                      <th className="py-2 pr-3">Mode</th>
                      <th className="py-2 pr-3 text-right">Amount</th>
                      <th className="py-2 text-right print:hidden">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.entries.map((entry) => {
                      const nextMode: FeeStatus = entry.fee_status === 'cash' ? 'upi' : 'cash';
                      const isBusy = busyId === entry.encounter_id;
                      return (
                        <tr
                          key={entry.entry_id}
                          data-testid={`ledger-row-${entry.encounter_id}`}
                          className="border-b border-light-outline-variant/60 font-body text-body-sm"
                        >
                          <td className="py-2.5 pr-3 font-mono tabular-nums">
                            #{entry.token_number}
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-light-on-surface">
                              {entry.patient_name}
                            </div>
                            <div className="font-mono text-label-sm text-light-on-surface-variant">
                              {formatTimeIst(entry.recorded_at)}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-label-sm text-light-on-surface-variant whitespace-nowrap">
                            {entry.receipt_number ?? '—'}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span className="inline-flex items-center px-2 py-0.5 rounded bg-light-surface-container text-light-on-surface font-label text-label-sm uppercase whitespace-nowrap">
                              {entry.fee_status}
                            </span>
                            {entry.upi_reference ? (
                              <span className="ml-1.5 font-mono text-label-sm text-light-on-surface-variant">
                                {entry.upi_reference}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatInrFromPaise(entry.amount_paise)}
                          </td>
                          <td className="py-2.5 text-right print:hidden">
                            {!entry.closed_at ? (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void handleRecordFee(
                                    entry.encounter_id,
                                    nextMode,
                                    entry.amount_paise,
                                    entry.fee_status,
                                  )
                                }
                                className="text-clinical-teal hover:underline font-label text-label-sm whitespace-nowrap disabled:opacity-50"
                              >
                                Switch to {nextMode.toUpperCase()}
                              </button>
                            ) : (
                              <span className="font-label text-label-sm text-light-on-surface-variant">
                                Locked
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <CashOutPanel
          key={`cash-out-${summary.date}`}
          entries={summary.cash_outs ?? []}
          canEdit={!summary.day_close}
          canAdd={summary.date === todayIstDate() && !summary.billing_active}
          busy={savingDay}
          onAdd={(input) => handleDay(() => recordCashOut(input), 'Cash paid out recorded')}
          onCancel={(id, reason) => handleDay(() => cancelCashOut(id, reason), 'Entry cancelled')}
        />

        <DayClosePanel
          key={`${summary.date}-${summary.day_close?.id ?? 'open'}`}
          summary={summary}
          busy={savingDay}
          onClose={(input) =>
            void handleDay(() => closeDayTally({ date: summary.date, ...input }), 'Day closed')
          }
          onReopen={(reason) =>
            void handleDay(() => reopenDayTally(summary.date, reason), 'Day reopened')
          }
        />

        {/* Printable summary footer */}
        <footer className="hidden print:block border-t border-light-outline-variant pt-4 text-body-sm">
          <p className="font-title">
            Day Close Summary ({summary.date}) — Total:{' '}
            {formatInrFromPaise(summary.totals.total_paise)} (Cash:{' '}
            {formatInrFromPaise(summary.totals.cash_paise)}, UPI:{' '}
            {formatInrFromPaise(summary.totals.upi_paise)}, Pending:{' '}
            {formatInrFromPaise(summary.totals.pending_paise)})
          </p>
        </footer>
      </div>
    </section>
  );
}
