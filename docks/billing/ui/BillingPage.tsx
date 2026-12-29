import { useDock } from '@clinic-os/dock-sdk/react';
import {
  Area,
  Choice,
  Field,
  MessageLine,
  OfflineMessage,
  SelectField,
  SkeletonRows,
  WordAction,
} from '@clinic-os/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildUpiUri,
  calculateDayTotals,
  csvCell,
  formatInrFromPaise,
  paiseToDecimalRupees,
  todayIstDate,
} from '../api/schemas';
import {
  addPayments,
  cancelCashOut,
  closeDay,
  fetchBillingSummary,
  fetchInvoiceReceipt,
  recordCashOut,
  reopenDay,
} from './api-client';
import { BillPanel } from './BillPanel';
import { itemsSummary, tokenLabel } from './bills';
import { BillsView } from './BillsView';
import { CashOutPanel } from './CashOutPanel';
import { ErrorLine, shortDay } from './common';
import { DayClosePanel, DayMoney } from './DayClosePanel';
import {
  emptyPaymentDraft,
  errorText,
  METHOD_LABEL,
  readPaymentDraft,
  type PaymentDraft,
} from './money';
import { NewBillDialog } from './NewBillDialog';
import { QrDialog, type QrTarget } from './QrDialog';
import { ReceiptDialog } from './ReceiptDialog';
import { RefundDialog } from './RefundDialog';
import { WriteOffDialog } from './WriteOffDialog';
import type {
  BillingInvoiceDto,
  BillingReceiptDto,
  BillingSummaryDto,
  UnbilledVisitDto,
} from './types';

export interface BillingPageProps {
  clinicName?: string;
  initialSummary?: BillingSummaryDto;
  skipInitialFetch?: boolean;
}

type View = 'bills' | 'drawer';

function emptySummary(date: string, clinicName: string): BillingSummaryDto {
  return {
    ok: true,
    date,
    clinic_name: clinicName,
    config: {
      clinic_gstin: '',
      default_gst_bps: 0,
      upi_vpa: '',
      upi_payee_name: clinicName,
      invoice_prefix: 'INV',
      allow_refunds: true,
    },
    totals: calculateDayTotals([], []),
    outstanding_paise: 0,
    day_payments: [],
    day_refunds: [],
    day_close: null,
    can_reopen_day: false,
    invoices: [],
  };
}

export function BillingPage({
  clinicName = '',
  initialSummary,
  skipInitialFetch = false,
}: BillingPageProps) {
  // Fees taken before Billing was on stay on their own page.
  const feeTally = useDock('fee-tally').enabled;
  const [selectedDate, setSelectedDate] = useState<string>(initialSummary?.date ?? todayIstDate());
  const [summary, setSummary] = useState<BillingSummaryDto>(
    initialSummary ?? emptySummary(selectedDate, clinicName),
  );
  const [loadFailed, setLoadFailed] = useState(false);
  /** The server said this person (a doctor) doesn't do front desk work. */
  const [frontDeskOnly, setFrontDeskOnly] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? !navigator.onLine
      : false,
  );

  /** False until the server, or the caller, gave the day's figures. */
  const [loadedDate, setLoadedDate] = useState<string | null>(initialSummary?.date ?? null);
  const [view, setView] = useState<View>('bills');
  const [doctorFilter, setDoctorFilter] = useState<string>('all');
  /** The new bill form: closed, for a patient still to be found, or for one visit. */
  const [builder, setBuilder] = useState<'new' | UnbilledVisitDto | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [settleDraft, setSettleDraft] = useState<PaymentDraft>(emptyPaymentDraft());
  const [settling, setSettling] = useState(false);
  const [qrTarget, setQrTarget] = useState<QrTarget | null>(null);
  const [receipt, setReceipt] = useState<BillingReceiptDto | null>(null);
  const [loadingReceipt, setLoadingReceipt] = useState(false);
  const [refundTarget, setRefundTarget] = useState<BillingInvoiceDto | null>(null);
  const [writeOffTarget, setWriteOffTarget] = useState<BillingInvoiceDto | null>(null);
  const [savingDay, setSavingDay] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  }, []);

  /** The day on screen, and the newest load of it. */
  const shownDate = useRef(selectedDate);
  const loadSeq = useRef(0);

  const loadSummary = useCallback(async (date: string) => {
    // Staff may have moved to another day while something was being saved or loaded.
    if (date !== shownDate.current) return;
    const seq = (loadSeq.current += 1);
    setLoadFailed(false);
    try {
      const next = await fetchBillingSummary(date);
      if (seq !== loadSeq.current) return;
      setSummary(next);
      setLoadedDate(date);
      setErrorMsg(null);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setFrontDeskOnly(err instanceof Error && err.message === 'front_desk_only');
      setErrorMsg(errorText(err, 'The bills could not be loaded. Try again.'));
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

  useEffect(() => {
    if (skipInitialFetch || typeof window === 'undefined') return;
    const receiptId = new URLSearchParams(window.location.search).get('receipt');
    if (!receiptId) return;
    void fetchInvoiceReceipt(receiptId)
      .then((res) => setReceipt(res.receipt))
      .catch(() => undefined);
  }, [skipInitialFetch]);

  const goToDay = (date: string) => {
    if (date === selectedDate) return;
    setSelectedId(null);
    setErrorMsg(null);
    // An answer still on its way is for the day that was left.
    shownDate.current = date;
    loadSeq.current += 1;
    setSelectedDate(date);
  };

  const openBill = (invoice: BillingInvoiceDto) => {
    setSelectedId(invoice.id);
    setSettleDraft(emptyPaymentDraft());
  };
  const selected = summary.invoices.find((i) => i.id === selectedId) ?? null;

  const handleSettle = async (target: BillingInvoiceDto) => {
    const paid = readPaymentDraft(settleDraft, target.due_paise);
    if (paid.problem) {
      setErrorMsg(paid.problem);
      return;
    }
    setSettling(true);
    setErrorMsg(null);
    try {
      await addPayments(target.id, {
        payments: paid.payments,
        expected_due_paise: target.due_paise,
      });
      showToast(`Collected ${formatInrFromPaise(target.due_paise - paid.leftPaise)}`);
      await loadSummary(selectedDate);
    } catch (err) {
      // Reload first: the usual reason is that someone else changed this bill.
      await loadSummary(selectedDate);
      setErrorMsg(errorText(err, 'The payment was not saved. Try again.'));
    } finally {
      setSettleDraft(emptyPaymentDraft());
      setSettling(false);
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

  const openQrForInvoice = (inv: BillingInvoiceDto, amountPaise = inv.due_paise) => {
    const vpa = summary.config.upi_vpa;
    const payeeName = summary.config.upi_payee_name || summary.clinic_name || clinicName;
    const uri = buildUpiUri({
      vpa,
      payeeName,
      amountPaise,
      transactionNote: `Invoice ${inv.invoice_number}`,
      transactionRef: inv.invoice_number,
    });
    if (!uri) {
      setErrorMsg('Configure clinic UPI VPA in dock settings to show QR');
      return;
    }
    setQrTarget({
      invoiceNumber: inv.invoice_number,
      amountPaise,
      vpa,
      payeeName,
      upiUri: uri,
    });
  };

  const openReceipt = async (inv: BillingInvoiceDto) => {
    setLoadingReceipt(true);
    setErrorMsg(null);
    try {
      const res = await fetchInvoiceReceipt(inv.id);
      setReceipt(res.receipt);
    } catch {
      // Fallback to already-loaded invoice snapshot so offline preview still works.
      const invHasGst =
        inv.cgst_paise + inv.sgst_paise > 0 || inv.line_items.some((li) => li.gst_bps > 0);
      setReceipt({
        clinic_name: summary.clinic_name || clinicName,
        clinic_gstin: inv.clinic_gstin ?? (invHasGst ? summary.config.clinic_gstin || null : null),
        upi_vpa: summary.config.upi_vpa || null,
        upi_payee_name: summary.config.upi_payee_name || summary.clinic_name || clinicName,
        upi_uri: inv.upi_uri ?? null,
        invoice: inv,
        line_items: inv.line_items,
        payments: inv.payments,
        refunds: inv.refunds,
      });
    } finally {
      setLoadingReceipt(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      'Invoice',
      'Token',
      'Patient ID',
      'Patient',
      'Doctor',
      'Items',
      'Subtotal (INR)',
      'CGST (INR)',
      'SGST (INR)',
      'Total (INR)',
      'Paid (INR)',
      'Refunded (INR)',
      'Due (INR)',
      'Status',
      'Payments',
    ].join(',');
    const rows = summary.invoices.map((inv) =>
      [
        csvCell(inv.invoice_number),
        csvCell(tokenLabel(inv)),
        csvCell(inv.patient_code ?? ''),
        csvCell(inv.patient_name),
        csvCell(inv.doctor_name ?? ''),
        csvCell(itemsSummary(inv)),
        csvCell(paiseToDecimalRupees(inv.subtotal_paise)),
        csvCell(paiseToDecimalRupees(inv.cgst_paise)),
        csvCell(paiseToDecimalRupees(inv.sgst_paise)),
        csvCell(paiseToDecimalRupees(inv.total_paise)),
        csvCell(paiseToDecimalRupees(inv.paid_paise)),
        csvCell(paiseToDecimalRupees(inv.refunded_paise)),
        csvCell(paiseToDecimalRupees(inv.due_paise)),
        csvCell(inv.status),
        csvCell(
          inv.payments
            .map((p) => `${METHOD_LABEL[p.method]} ${paiseToDecimalRupees(p.amount_paise)}`)
            .join('; '),
        ),
      ].join(','),
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `billing-${summary.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const current = loadedDate === selectedDate;

  if (frontDeskOnly) {
    return (
      <section
        data-dock-page="billing"
        className="flex-1 bg-white p-5 font-soma text-soma-md text-soma-ink"
      >
        <p className="text-soma-lg">The front desk takes payments and makes the bills.</p>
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
      data-dock-page="billing"
      className="flex flex-1 flex-col bg-white font-soma text-soma-md text-soma-ink"
    >
      <OfflineMessage offline={isOffline} />
      <div
        className={`flex flex-1 flex-col lg:flex-row lg:items-stretch ${receipt ? 'print:hidden' : ''}`}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-4 p-5">
          <header className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <h1 className="mr-auto font-soma-head text-soma-title">
              Billing, {shortDay(selectedDate)}
            </h1>
            <div className="flex flex-wrap items-end gap-x-6 print:hidden">
              <Field
                label="Day"
                aria-label="Invoice date"
                type="date"
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) goToDay(e.target.value);
                }}
              />
              <WordAction onClick={handleExportCsv} disabled={!current}>
                Export CSV
              </WordAction>
              <WordAction
                aria-label="Refresh ledger"
                onClick={() => void loadSummary(selectedDate)}
              >
                Refresh
              </WordAction>
              <WordAction onClick={() => setBuilder('new')}>New Invoice</WordAction>
              {feeTally && (
                <a
                  href="/fee-tally"
                  className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline md:min-h-[40px]"
                >
                  Earlier fees
                </a>
              )}
            </div>
          </header>

          {errorMsg ? <ErrorLine message={errorMsg} onDismiss={() => setErrorMsg(null)} /> : null}

          {!current ? (
            loadFailed ? (
              <WordAction className="self-start" onClick={() => void loadSummary(selectedDate)}>
                Try again
              </WordAction>
            ) : (
              <SkeletonRows label="Loading bills" />
            )
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-x-6 gap-y-2 print:hidden">
                <Choice<View>
                  label="Show"
                  options={[
                    { value: 'bills', label: 'Bills' },
                    { value: 'drawer', label: 'Cash drawer' },
                  ]}
                  value={view}
                  onChange={setView}
                />
                {view === 'bills' &&
                  ((summary.doctors?.length ?? 0) > 1 || (summary.by_doctor?.length ?? 0) > 1) && (
                    <SelectField
                      label="Doctor"
                      value={doctorFilter}
                      onChange={(e) => setDoctorFilter(e.target.value)}
                    >
                      <option value="all">All doctors</option>
                      {(summary.doctors ?? []).map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.cabin ? `${d.name} (${d.cabin})` : d.name}
                        </option>
                      ))}
                      {summary.invoices.some((i) => !i.doctor_id) && (
                        <option value="unassigned">Unassigned</option>
                      )}
                    </SelectField>
                  )}
              </div>
              {/* Both stay mounted, so a half-counted drawer is not lost by looking at a bill. */}
              <div hidden={view !== 'bills'}>
                <BillsView
                  summary={summary}
                  doctorFilter={doctorFilter}
                  selectedId={selectedId}
                  onOpen={openBill}
                  onNewBill={() => setBuilder('new')}
                  onBillVisit={setBuilder}
                  onDay={goToDay}
                />
              </div>
              <div hidden={view !== 'drawer'} className="max-w-2xl">
                <div className="flex flex-col items-start gap-6 [&>*]:w-full">
                  <DayMoney summary={summary} />
                  <CashOutPanel
                    key={`cash-out-${summary.date}`}
                    entries={summary.cash_outs ?? []}
                    canEdit={!summary.day_close}
                    canAdd={summary.date === todayIstDate()}
                    busy={savingDay}
                    onAdd={(input) =>
                      handleDay(() => recordCashOut(input), 'Cash paid out recorded')
                    }
                    onCancel={(id, reason) =>
                      handleDay(() => cancelCashOut(id, reason), 'Entry cancelled')
                    }
                  />
                  <WordAction className="!w-auto print:hidden" onClick={() => window.print()}>
                    Print summary
                  </WordAction>
                </div>
              </div>
            </>
          )}
        </div>

        {current ? (
          <Area
            tone="side"
            aria-label={view === 'bills' ? 'Chosen bill' : 'Count the cash'}
            className="lg:w-[22rem] lg:shrink-0"
          >
            <div hidden={view !== 'bills'}>
              {selected ? (
                <BillPanel
                  key={selected.id}
                  invoice={selected}
                  draft={settleDraft}
                  busy={settling}
                  canRefund={
                    summary.config.allow_refunds &&
                    !summary.day_close &&
                    selected.remaining_paid_paise > 0
                  }
                  canWriteOff={summary.can_write_off ?? false}
                  hasUpiId={Boolean(summary.config.upi_vpa)}
                  receiptBusy={loadingReceipt}
                  onDraft={setSettleDraft}
                  onTake={() => void handleSettle(selected)}
                  onShowQr={(paise) => openQrForInvoice(selected, paise)}
                  onReceipt={() => void openReceipt(selected)}
                  onRefund={() => setRefundTarget(selected)}
                  onWriteOff={() => setWriteOffTarget(selected)}
                />
              ) : (
                <p className="text-soma-muted">
                  Choose a bill to take money, print its receipt or refund it.
                </p>
              )}
            </div>
            <div hidden={view !== 'drawer'}>
              <DayClosePanel
                key={`${summary.date}-${summary.day_close?.id ?? 'open'}`}
                summary={summary}
                busy={savingDay}
                onClose={(input) =>
                  void handleDay(() => closeDay({ date: summary.date, ...input }), 'Day closed')
                }
                onReopen={(reason) =>
                  void handleDay(() => reopenDay(summary.date, reason), 'Day reopened')
                }
              />
            </div>
          </Area>
        ) : null}
      </div>

      {toastMsg ? (
        <MessageLine
          lead={toastMsg}
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 !bg-soma-band print:hidden"
        />
      ) : null}
      {builder ? (
        <NewBillDialog
          // A visit of a day already closed can still be billed, on today's list.
          date={builder !== 'new' && summary.day_close ? todayIstDate() : selectedDate}
          defaultGstBps={
            Number(summary.config.default_gst_rate ?? 0) * 100 || summary.config.default_gst_bps
          }
          gstEnabled={summary.config.gst_enabled}
          gstMode={summary.config.gst_mode}
          clinicGstin={summary.config.clinic_gstin}
          visit={builder === 'new' ? null : builder}
          onClose={() => setBuilder(null)}
          onSaved={async ({ leftPaise, invoiceId, printReceipt }) => {
            setBuilder(null);
            await loadSummary(selectedDate);
            showToast(
              leftPaise > 0
                ? `Invoice issued, ${formatInrFromPaise(leftPaise)} due`
                : 'Invoice issued and settled',
            );
            if (printReceipt && invoiceId) {
              try {
                const res = await fetchInvoiceReceipt(invoiceId);
                setReceipt(res.receipt);
              } catch {
                // Invoice is already saved; staff can open receipt from the list.
              }
            }
          }}
        />
      ) : null}
      {receipt ? (
        <ReceiptDialog
          receipt={receipt}
          onShowQr={() => openQrForInvoice(receipt.invoice)}
          onClose={() => setReceipt(null)}
        />
      ) : null}
      {qrTarget ? <QrDialog target={qrTarget} onClose={() => setQrTarget(null)} /> : null}
      {refundTarget ? (
        <RefundDialog
          invoice={refundTarget}
          onClose={() => setRefundTarget(null)}
          onRefunded={async (paise) => {
            setRefundTarget(null);
            await loadSummary(selectedDate);
            showToast(`Refunded ${formatInrFromPaise(paise)}`);
          }}
        />
      ) : null}
      {writeOffTarget ? (
        <WriteOffDialog
          invoice={writeOffTarget}
          onClose={() => setWriteOffTarget(null)}
          onWrittenOff={async () => {
            setWriteOffTarget(null);
            await loadSummary(selectedDate);
            showToast(`Wrote off ${formatInrFromPaise(writeOffTarget.due_paise)}`);
          }}
        />
      ) : null}
    </section>
  );
}

export default BillingPage;
