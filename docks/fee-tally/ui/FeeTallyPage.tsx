import { Area, Field, MessageLine, OfflineMessage, Table, WordAction } from '@clinic-os/ui';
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
import type { DaySummaryDto, FeeStatus, PaidFeeEntryDto } from './types';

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
  clinicName = '',
  initialSummary,
  skipInitialFetch = false,
}: FeeTallyPageProps) {
  const [selectedDate, setSelectedDate] = useState<string>(initialSummary?.date ?? todayIstDate());
  const [summary, setSummary] = useState<DaySummaryDto>(
    initialSummary ?? emptySummary(selectedDate),
  );
  /** The day the figures on screen belong to; null until there are any. */
  const [loadedDate, setLoadedDate] = useState<string | null>(initialSummary?.date ?? null);
  const [loadFailed, setLoadFailed] = useState(false);
  /** The server said this person (a doctor) doesn't do front desk work. */
  const [frontDeskOnly, setFrontDeskOnly] = useState(false);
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
    setLoadFailed(false);
    try {
      const next = await fetchDaySummary(date);
      setSummary(next);
      setLoadedDate(date);
      setErrorMsg(null);
    } catch (err) {
      setFrontDeskOnly(err instanceof Error && err.message === 'front_desk_only');
      setErrorMsg(errorText(err, 'The day could not be loaded. Try again.'));
      setLoadFailed(true);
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

  const current = loadedDate === selectedDate;
  const { totals } = summary;
  const figures = [
    ['total-collected', 'Total Collected', totals.total_paise, `${totals.paid_count} paid visits`],
    ['cash-total', 'Cash', totals.cash_paise, `${totals.cash_count} cash receipts`],
    ['upi-total', 'UPI', totals.upi_paise, `${totals.upi_count} UPI transfers`],
    ['pending-total', 'Pending', totals.pending_paise, `${totals.unpaid_count} unpaid visits`],
  ] as const;

  if (frontDeskOnly) {
    return (
      <section
        data-dock-page="fee-tally"
        className="flex-1 bg-white p-5 font-soma text-soma-md text-soma-ink"
      >
        <p className="text-soma-lg">The front desk takes payments and closes the day.</p>
        <a
          href="/consult"
          className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline"
        >
          Back to the consultation
        </a>
      </section>
    );
  }

  return (
    <section
      data-dock-page="fee-tally"
      className="flex-1 bg-white font-soma text-soma-md text-soma-ink"
    >
      <OfflineMessage offline={isOffline} />
      <div className="flex flex-col gap-4 p-5">
        <header className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="mr-auto">
            <h1 className="font-soma-head text-soma-title">Billing &amp; Day Close</h1>
            <p className="text-soma-sm text-soma-muted">
              {[clinicName, summary.date].filter(Boolean).join(', ')}
              {summary.closed_at ? `, closed at ${formatTimeIst(summary.closed_at)} IST` : ''}
            </p>
            {summary.day_closed ? <p className="font-semibold">Day Closed</p> : null}
          </div>
          <div className="flex flex-wrap items-end gap-x-6 print:hidden">
            <Field
              label="Date"
              aria-label="Billing date"
              type="date"
              value={selectedDate}
              onChange={(e) => {
                if (!e.target.value) return;
                setErrorMsg(null);
                setSelectedDate(e.target.value);
              }}
            />
            <WordAction onClick={() => void loadSummary(selectedDate)}>Refresh</WordAction>
            <WordAction onClick={handlePrint}>Print Summary</WordAction>
          </div>
        </header>

        {errorMsg ? <MessageLine tone="danger" lead={errorMsg} /> : null}

        {!current ? (
          loadFailed ? (
            <WordAction className="self-start" onClick={() => void loadSummary(selectedDate)}>
              Try again
            </WordAction>
          ) : (
            <FeeTallySkeleton />
          )
        ) : (
          <>
            {summary.billing_active ? (
              <p>
                Payments are taken in{' '}
                <a href="/billing" className="font-semibold text-soma-pen underline">
                  Billing
                </a>
                . Only fees taken here before are shown.
              </p>
            ) : null}

            <section aria-label="Day totals by payment mode" className="bg-soma-band px-3 py-3">
              <dl className="flex flex-wrap gap-x-10 gap-y-2 tabular-nums">
                {figures.map(([id, label, paise, count]) => (
                  <div key={id}>
                    <dt className="text-soma-sm text-soma-muted">{label}</dt>
                    <dd
                      data-testid={id}
                      className={`whitespace-nowrap text-soma-h2 ${id === 'pending-total' ? 'text-soma-amber' : ''}`}
                    >
                      {formatInrFromPaise(paise)}
                    </dd>
                    <dd className="text-soma-sm text-soma-muted">{count}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              <Area aria-label="Unpaid visits" className="lg:col-span-5 print:col-span-12">
                <h2 className="text-soma-h2 font-semibold">
                  Unpaid Visits ({summary.unpaid.length})
                </h2>
                {summary.unpaid.length === 0 ? (
                  <p className="py-4 text-soma-muted">
                    {summary.billing_active
                      ? 'Billing shows what is due.'
                      : `All checked-in visits for ${summary.date} are settled.`}
                  </p>
                ) : (
                  <ul>
                    {summary.unpaid.map((visit) => {
                      const defaultInr = String(visit.expected_amount_paise / 100);
                      const amountVal = amountDrafts[visit.encounter_id] ?? defaultInr;
                      const refVal = upiRefDrafts[visit.encounter_id] ?? '';
                      const isBusy = busyId === visit.encounter_id || summary.day_closed;
                      const cashVal = cashDrafts[visit.encounter_id] ?? '';
                      const feePaise = parseRupeesToPaise(amountVal);
                      const receivedPaise = parseRupeesToPaise(cashVal);
                      const change =
                        feePaise === null || receivedPaise === null
                          ? null
                          : receivedPaise - feePaise;
                      return (
                        <li
                          key={visit.encounter_id}
                          data-testid={`unpaid-row-${visit.encounter_id}`}
                          className="border-b border-soma-field py-3"
                        >
                          <p>
                            <strong className="text-soma-lg font-semibold">
                              {visit.patient_name}
                            </strong>
                            <span className="text-soma-sm text-soma-muted">
                              {' '}
                              #{visit.token_number}, {visit.patient_phone}
                            </span>{' '}
                            <span className="font-semibold text-soma-amber">Due</span>
                          </p>
                          <div className="flex flex-wrap items-end gap-x-4 gap-y-2 print:hidden">
                            <Field
                              label="Fee ₹"
                              aria-label={`Fee amount for ${visit.patient_name}`}
                              className="w-24"
                              type="number"
                              min={0}
                              step={50}
                              value={amountVal}
                              onChange={(e) =>
                                setAmountDrafts((prev) => ({
                                  ...prev,
                                  [visit.encounter_id]: e.target.value,
                                }))
                              }
                            />
                            <Field
                              label="Cash received ₹"
                              aria-label={`Cash received from ${visit.patient_name}`}
                              className="w-32"
                              inputMode="decimal"
                              value={cashVal}
                              onChange={(e) =>
                                setCashDrafts((prev) => ({
                                  ...prev,
                                  [visit.encounter_id]: e.target.value,
                                }))
                              }
                            />
                            <Field
                              label="UPI ref (optional)"
                              aria-label={`UPI reference for ${visit.patient_name}`}
                              className="min-w-[8rem] flex-1"
                              value={refVal}
                              onChange={(e) =>
                                setUpiRefDrafts((prev) => ({
                                  ...prev,
                                  [visit.encounter_id]: e.target.value,
                                }))
                              }
                            />
                            {(['cash', 'upi'] as const).map((mode) => (
                              <WordAction
                                key={mode}
                                disabled={isBusy}
                                onClick={() =>
                                  void handleRecordFee(
                                    visit.encounter_id,
                                    mode,
                                    visit.expected_amount_paise,
                                    'due',
                                  )
                                }
                              >
                                {mode === 'cash' ? 'Cash' : 'UPI'}
                              </WordAction>
                            ))}
                          </div>
                          <p
                            data-testid={`change-${visit.encounter_id}`}
                            aria-live="polite"
                            className="font-semibold tabular-nums"
                          >
                            {change === null
                              ? ''
                              : change < 0
                                ? `${formatInrFromPaise(-change)} short`
                                : `Give back ${formatInrFromPaise(change)}`}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Area>

              <section
                aria-label="Daily collection ledger"
                className="min-w-0 lg:col-span-7 print:col-span-12"
              >
                <h2 className="pb-2 text-soma-h2 font-semibold">
                  Collection Ledger ({summary.entries.length})
                </h2>
                {summary.entries.length === 0 ? (
                  <p className="py-4 text-soma-muted">No fees recorded yet for {summary.date}.</p>
                ) : (
                  <Table<PaidFeeEntryDto>
                    caption={`Fees taken on ${summary.date}`}
                    rows={summary.entries}
                    rowKey={(e) => e.entry_id}
                    columns={[
                      { id: 'token', header: 'Token', cell: (e) => `#${e.token_number}` },
                      {
                        id: 'patient',
                        header: 'Patient',
                        cell: (e) => (
                          <span data-testid={`ledger-row-${e.encounter_id}`} className="block">
                            <span className="block font-semibold">{e.patient_name}</span>
                            <span className="block text-soma-sm text-soma-muted">
                              {formatTimeIst(e.recorded_at)}
                              {e.receipt_number ? `, ${e.receipt_number}` : ''}
                            </span>
                          </span>
                        ),
                      },
                      {
                        id: 'mode',
                        header: 'Mode',
                        cell: (e) =>
                          `${e.fee_status === 'upi' ? 'UPI' : 'Cash'}${e.upi_reference ? `, ${e.upi_reference}` : ''}`,
                      },
                      {
                        id: 'amount',
                        header: 'Amount',
                        numeric: true,
                        cell: (e) => formatInrFromPaise(e.amount_paise),
                      },
                      {
                        id: 'action',
                        header: 'Action',
                        numeric: true,
                        cell: (e) => {
                          if (e.closed_at) {
                            return <span className="text-soma-muted">Locked</span>;
                          }
                          const next: FeeStatus = e.fee_status === 'cash' ? 'upi' : 'cash';
                          return (
                            <WordAction
                              disabled={busyId === e.encounter_id}
                              className="print:hidden"
                              onClick={() =>
                                void handleRecordFee(
                                  e.encounter_id,
                                  next,
                                  e.amount_paise,
                                  e.fee_status,
                                )
                              }
                            >
                              Switch to {next.toUpperCase()}
                            </WordAction>
                          );
                        },
                      },
                    ]}
                  />
                )}
              </section>
            </div>

            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
              <CashOutPanel
                key={`cash-out-${summary.date}`}
                entries={summary.cash_outs ?? []}
                canEdit={!summary.day_close}
                canAdd={summary.date === todayIstDate() && !summary.billing_active}
                busy={savingDay}
                onAdd={(input) => handleDay(() => recordCashOut(input), 'Cash paid out recorded')}
                onCancel={(id, reason) =>
                  handleDay(() => cancelCashOut(id, reason), 'Entry cancelled')
                }
              />
              <DayClosePanel
                key={`${summary.date}-${summary.day_close?.id ?? 'open'}`}
                summary={summary}
                busy={savingDay}
                onClose={(input) =>
                  void handleDay(
                    () => closeDayTally({ date: summary.date, ...input }),
                    'Day closed',
                  )
                }
                onReopen={(reason) =>
                  void handleDay(() => reopenDayTally(summary.date, reason), 'Day reopened')
                }
              />
            </div>

            <footer className="hidden border-t border-soma-field pt-4 print:block">
              <p className="font-semibold">
                Day Close Summary ({summary.date}), Total: {formatInrFromPaise(totals.total_paise)}{' '}
                (Cash: {formatInrFromPaise(totals.cash_paise)}, UPI:{' '}
                {formatInrFromPaise(totals.upi_paise)}, Pending:{' '}
                {formatInrFromPaise(totals.pending_paise)})
              </p>
            </footer>
          </>
        )}
      </div>
      {toastMsg ? (
        <MessageLine
          lead={toastMsg}
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 !bg-soma-band print:hidden"
        />
      ) : null}
    </section>
  );
}
