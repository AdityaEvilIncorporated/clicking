import { ClinicalToast, OfflineHairlineBar } from '@clinic-os/ui';
import {
  Check,
  Copy,
  Download,
  Plus,
  Printer,
  QrCode,
  Receipt,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildUpiUri,
  calculateInvoiceTotals,
  csvCell,
  formatGstPercent,
  formatInrFromPaise,
  GST_SLAB_OPTIONS,
  paiseToDecimalRupees,
  parseRupeesToPaise,
  todayIstDate,
  type LineItemCategory,
  type PaymentMethod,
} from '../api/schemas';
import {
  createInvoice,
  fetchBillingPatients,
  fetchBillingSummary,
  fetchInvoiceReceipt,
  refundInvoice,
  settleInvoice,
} from './api-client';
import { generateQrMatrix, qrMatrixToSvgPath } from './qr';
import { Skeleton } from './Skeleton';
import type {
  BillingInvoiceDto,
  BillingPatientOptionDto,
  BillingReceiptDto,
  BillingSummaryDto,
} from './types';

export interface BillingPageProps {
  clinicName?: string;
  initialSummary?: BillingSummaryDto;
  initialPatients?: BillingPatientOptionDto[];
  skipInitialFetch?: boolean;
}

interface DraftLineItem {
  key: string;
  category: LineItemCategory;
  description: string;
  quantity: string;
  unitPriceInr: string;
  gstBps: number;
}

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
    totals: {
      total_paise: 0,
      net_paise: 0,
      cash_paise: 0,
      upi_paise: 0,
      card_paise: 0,
      other_paise: 0,
      pending_paise: 0,
      refunded_paise: 0,
      paid_count: 0,
      due_count: 0,
      invoice_count: 0,
    },
    invoices: [],
  };
}

function UpiQrSvg({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const matrix = generateQrMatrix(value);
    return { size: matrix.length, path: qrMatrixToSvgPath(matrix) };
  }, [value]);

  const quiet = 2;
  const viewBox = `${-quiet} ${-quiet} ${size + quiet * 2} ${size + quiet * 2}`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={viewBox}
      width={220}
      height={220}
      className="rounded border border-light-outline-variant bg-white"
      shapeRendering="crispEdges"
    >
      <rect
        x={-quiet}
        y={-quiet}
        width={size + quiet * 2}
        height={size + quiet * 2}
        fill="#FFFFFF"
      />
      <path d={path} fill="#0F172A" />
    </svg>
  );
}

function modeBadge(invoice: BillingInvoiceDto): { label: string; className: string } {
  if (invoice.status === 'refunded') {
    return { label: 'Refunded', className: 'bg-safety-red-bg text-on-safety-red-bg' };
  }
  if (invoice.status === 'partially_refunded') {
    return { label: 'Part Refund', className: 'bg-safety-amber-bg text-on-safety-amber-bg' };
  }
  const m = invoice.payment_method ?? 'other';
  const label = m === 'upi' ? 'UPI' : m === 'cash' ? 'Cash' : m === 'card' ? 'Card' : 'Other';
  return { label, className: 'bg-safety-green-bg text-on-safety-green-bg' };
}

function makeDraftLine(defaultGstBps: number, idx: number): DraftLineItem {
  return {
    key: `line-${Date.now()}-${idx}`,
    category: 'consultation',
    description: idx === 0 ? 'OPD Consultation' : '',
    quantity: '1',
    unitPriceInr: idx === 0 ? '500' : '',
    gstBps: defaultGstBps,
  };
}

function formatDateTimeIst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function itemsSummary(invoice: BillingInvoiceDto): string {
  if (invoice.line_items.length === 0) return '—';
  return invoice.line_items
    .map((li) => (li.quantity > 1 ? `${li.description} x${li.quantity}` : li.description))
    .join(' + ');
}

export function BillingPage({
  clinicName = 'Clinic OS',
  initialSummary,
  initialPatients = [],
  skipInitialFetch = false,
}: BillingPageProps) {
  const [selectedDate, setSelectedDate] = useState<string>(initialSummary?.date ?? todayIstDate());
  const [summary, setSummary] = useState<BillingSummaryDto>(
    initialSummary ?? emptySummary(selectedDate, clinicName),
  );
  const [patients, setPatients] = useState<BillingPatientOptionDto[]>(initialPatients);
  const [loading, setLoading] = useState<boolean>(!initialSummary && !skipInitialFetch);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? !navigator.onLine
      : false,
  );

  // Invoice builder drawer state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [patientId, setPatientId] = useState<string>(initialPatients[0]?.id ?? '');
  const [draftLines, setDraftLines] = useState<DraftLineItem[]>([makeDraftLine(0, 0)]);
  const [gstinDraft, setGstinDraft] = useState<string>('');
  const [payMode, setPayMode] = useState<'due' | PaymentMethod>('upi');
  const [upiRefDraft, setUpiRefDraft] = useState<string>('');
  const [noteDraft, setNoteDraft] = useState<string>('');
  const [savingInvoice, setSavingInvoice] = useState(false);

  // Settle modal state
  const [settleTarget, setSettleTarget] = useState<BillingInvoiceDto | null>(null);
  const [settleMethod, setSettleMethod] = useState<PaymentMethod>('upi');
  const [settleUpiRef, setSettleUpiRef] = useState('');
  const [settling, setSettling] = useState(false);

  // UPI QR modal state
  const [qrTarget, setQrTarget] = useState<{
    invoiceNumber: string;
    amountPaise: number;
    vpa: string;
    payeeName: string;
    upiUri: string;
  } | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);

  // Receipt modal state
  const [receiptModal, setReceiptModal] = useState<BillingReceiptDto | null>(null);
  const [loadingReceipt, setLoadingReceipt] = useState(false);

  // Refund dialog state
  const [refundTarget, setRefundTarget] = useState<BillingInvoiceDto | null>(null);
  const [refundAmountInr, setRefundAmountInr] = useState('');
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash');
  const [refundReason, setRefundReason] = useState('');
  const [refundRef, setRefundRef] = useState('');
  const [savingRefund, setSavingRefund] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  }, []);

  const loadSummary = useCallback(async (date: string) => {
    try {
      const next = await fetchBillingSummary(date);
      setSummary(next);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load billing summary');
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

  const openBuilder = async () => {
    setGstinDraft(summary.config.clinic_gstin);
    setDraftLines([makeDraftLine(summary.config.default_gst_bps, 0)]);
    setPayMode('upi');
    setUpiRefDraft('');
    setNoteDraft('');
    setBuilderOpen(true);
    if (patients.length === 0 && !skipInitialFetch) {
      try {
        const res = await fetchBillingPatients();
        setPatients(res.patients);
        if (res.patients[0] && !patientId) setPatientId(res.patients[0].id);
      } catch {
        // Leave selectable list empty if fetch fails; user sees error banner on submit.
      }
    }
  };

  const previewTotals = useMemo(() => {
    const valid = draftLines
      .map((line) => {
        const qty = Number.parseInt(line.quantity, 10);
        const pricePaise = parseRupeesToPaise(line.unitPriceInr);
        if (!Number.isFinite(qty) || qty < 1 || pricePaise === null) return null;
        return {
          category: line.category,
          description: line.description.trim() || 'Item',
          quantity: qty,
          unit_price_paise: pricePaise,
          gst_bps: line.gstBps,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    if (valid.length === 0) {
      return { subtotal_paise: 0, cgst_paise: 0, sgst_paise: 0, total_paise: 0, count: 0 };
    }
    const calc = calculateInvoiceTotals(valid);
    return {
      subtotal_paise: calc.subtotal_paise,
      cgst_paise: calc.cgst_paise,
      sgst_paise: calc.sgst_paise,
      total_paise: calc.total_paise,
      count: valid.length,
    };
  }, [draftLines]);

  const handleCreateInvoice = async () => {
    if (!patientId) {
      setErrorMsg('Please select a patient');
      return;
    }
    const lineItems = [];
    for (const line of draftLines) {
      const desc = line.description.trim();
      const qty = Number.parseInt(line.quantity, 10);
      const pricePaise = parseRupeesToPaise(line.unitPriceInr);
      if (!desc || !Number.isFinite(qty) || qty < 1 || pricePaise === null) {
        setErrorMsg('Please fill valid description, quantity, and amount for every line item');
        return;
      }
      lineItems.push({
        category: line.category,
        description: desc,
        quantity: qty,
        unit_price_paise: pricePaise,
        gst_bps: line.gstBps,
      });
    }

    setSavingInvoice(true);
    setErrorMsg(null);
    try {
      const gstinTrimmed = gstinDraft.trim().toUpperCase();
      await createInvoice({
        patient_id: patientId,
        line_items: lineItems,
        invoice_date: selectedDate,
        ...(gstinTrimmed ? { clinic_gstin: gstinTrimmed } : { clinic_gstin: null }),
        ...(payMode === 'due'
          ? { payment_method: null, settle_immediately: false }
          : {
              payment_method: payMode,
              settle_immediately: true,
              ...(payMode === 'upi' && upiRefDraft.trim()
                ? { upi_reference: upiRefDraft.trim() }
                : {}),
            }),
        ...(noteDraft.trim() ? { note: noteDraft.trim() } : {}),
      });
      setBuilderOpen(false);
      await loadSummary(selectedDate);
      showToast(payMode === 'due' ? 'Invoice issued as Due' : 'Invoice issued and settled');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to issue invoice');
    } finally {
      setSavingInvoice(false);
    }
  };

  const handleSettleSubmit = async () => {
    if (!settleTarget) return;
    setSettling(true);
    setErrorMsg(null);
    try {
      await settleInvoice(settleTarget.id, {
        payment_method: settleMethod,
        ...(settleMethod === 'upi' && settleUpiRef.trim()
          ? { upi_reference: settleUpiRef.trim() }
          : {}),
      });
      setSettleTarget(null);
      setSettleUpiRef('');
      await loadSummary(selectedDate);
      showToast(
        `Collected ${formatInrFromPaise(settleTarget.total_paise)} via ${settleMethod.toUpperCase()}`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to settle invoice');
    } finally {
      setSettling(false);
    }
  };

  const openQrForInvoice = (inv: BillingInvoiceDto) => {
    const vpa = summary.config.upi_vpa;
    const payeeName = summary.config.upi_payee_name || summary.clinic_name || clinicName;
    const amountPaise =
      inv.status === 'due' ? inv.total_paise : inv.remaining_paid_paise || inv.total_paise;
    const uri =
      inv.upi_uri ??
      buildUpiUri({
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
    setCopiedUri(false);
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
      setReceiptModal(res.receipt);
    } catch {
      // Fallback to already-loaded invoice snapshot so offline preview still works.
      setReceiptModal({
        clinic_name: summary.clinic_name || clinicName,
        clinic_gstin: inv.clinic_gstin ?? (summary.config.clinic_gstin || null),
        upi_vpa: summary.config.upi_vpa || null,
        upi_payee_name: summary.config.upi_payee_name || summary.clinic_name || clinicName,
        upi_uri: inv.upi_uri ?? null,
        invoice: inv,
        line_items: inv.line_items,
        refunds: inv.refunds,
      });
    } finally {
      setLoadingReceipt(false);
    }
  };

  const handleRefundSubmit = async () => {
    if (!refundTarget) return;
    const amountPaise = parseRupeesToPaise(refundAmountInr);
    if (amountPaise === null || amountPaise <= 0) {
      setErrorMsg('Enter a valid positive refund amount');
      return;
    }
    if (amountPaise > refundTarget.remaining_paid_paise) {
      setErrorMsg(
        `Refund cannot exceed remaining paid amount (${formatInrFromPaise(refundTarget.remaining_paid_paise)})`,
      );
      return;
    }
    if (!refundReason.trim()) {
      setErrorMsg('Refund reason is required');
      return;
    }
    setSavingRefund(true);
    setErrorMsg(null);
    try {
      await refundInvoice(refundTarget.id, {
        amount_paise: amountPaise,
        method: refundMethod,
        reason: refundReason.trim(),
        ...(refundRef.trim() ? { reference: refundRef.trim() } : {}),
      });
      setRefundTarget(null);
      setRefundAmountInr('');
      setRefundReason('');
      setRefundRef('');
      await loadSummary(selectedDate);
      showToast(`Refunded ${formatInrFromPaise(amountPaise)}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process refund');
    } finally {
      setSavingRefund(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      'Invoice',
      'Token',
      'Patient',
      'Items',
      'Subtotal (INR)',
      'CGST (INR)',
      'SGST (INR)',
      'Total (INR)',
      'Paid (INR)',
      'Refunded (INR)',
      'Status',
      'Mode',
    ].join(',');
    const rows = summary.invoices.map((inv) =>
      [
        csvCell(inv.invoice_number),
        csvCell(inv.token_number ? `A-${inv.token_number}` : ''),
        csvCell(inv.patient_name),
        csvCell(itemsSummary(inv)),
        csvCell(paiseToDecimalRupees(inv.subtotal_paise)),
        csvCell(paiseToDecimalRupees(inv.cgst_paise)),
        csvCell(paiseToDecimalRupees(inv.sgst_paise)),
        csvCell(paiseToDecimalRupees(inv.total_paise)),
        csvCell(paiseToDecimalRupees(inv.paid_paise)),
        csvCell(paiseToDecimalRupees(inv.refunded_paise)),
        csvCell(inv.status),
        csvCell(inv.payment_method ?? 'due'),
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

  const handleCopyUri = async (uri: string) => {
    try {
      await navigator.clipboard.writeText(uri);
      setCopiedUri(true);
      setTimeout(() => setCopiedUri(false), 2000);
    } catch {
      // Clipboard may be blocked in headless browsers.
    }
  };

  if (loading) {
    return (
      <section data-dock-page="billing" className="min-h-screen bg-light-background p-gutter-xl">
        <Skeleton />
      </section>
    );
  }

  return (
    <section
      data-dock-page="billing"
      className="min-h-screen bg-light-background text-light-on-background flex flex-col"
    >
      <OfflineHairlineBar offline={isOffline} />
      <ClinicalToast
        visible={Boolean(toastMsg)}
        {...(toastMsg ? { message: toastMsg } : {})}
        onDismiss={() => setToastMsg(null)}
      />

      <div className="max-w-5xl w-full mx-auto px-gutter-xl py-gutter-lg flex flex-col gap-gutter-lg">
        {/* Header aligned to Stitch a6_billing_day_close */}
        <header className="flex flex-wrap items-center justify-between gap-gutter-md border-b border-light-outline-variant pb-gutter-md print:hidden">
          <div className="flex items-center gap-gutter-sm">
            <div className="w-8 h-8 rounded bg-clinical-teal text-light-on-primary flex items-center justify-center shrink-0">
              <Receipt className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h1 className="font-title text-title-md text-light-on-surface">
                {summary.clinic_name || clinicName} · Billing
              </h1>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                Itemized OPD invoices &amp; day ledger · {summary.date}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-gutter-sm">
            <input
              type="date"
              aria-label="Invoice date"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) setSelectedDate(e.target.value);
              }}
              className="min-h-[36px] px-2.5 rounded border border-light-outline-variant bg-light-surface text-light-on-surface font-mono text-body-sm"
            />
            <button
              type="button"
              onClick={handleExportCsv}
              className="min-h-[36px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-label text-label-sm text-light-on-surface hover:bg-light-surface-container inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-state-change"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => void loadSummary(selectedDate)}
              className="min-h-[36px] px-gutter-md rounded border border-light-outline-variant bg-light-surface font-label text-label-sm text-light-on-surface hover:bg-light-surface-container inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-state-change"
              aria-label="Refresh ledger"
            >
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => void openBuilder()}
              className="min-h-[36px] px-gutter-md rounded bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-sm inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-state-change"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              New Invoice
            </button>
          </div>
        </header>

        {errorMsg ? (
          <div
            role="alert"
            className="rounded border border-safety-red bg-safety-red-bg text-on-safety-red-bg px-gutter-md py-gutter-sm font-body text-body-sm flex items-center justify-between gap-2 print:hidden"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => setErrorMsg(null)}
              className="p-0.5 rounded hover:bg-black/5"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Minimalist 4-KPI Top Strip (Stitch a6) */}
        <section
          aria-label="Billing totals"
          className="grid grid-cols-2 sm:grid-cols-4 gap-gutter-md tabular-nums"
        >
          <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-md">
            <span className="font-label text-label-sm text-light-on-surface-variant">
              Total Today
            </span>
            <p
              data-testid="billing-total"
              className="font-headline text-headline-md text-light-on-surface mt-gutter-xs"
            >
              {formatInrFromPaise(summary.totals.total_paise)}
            </p>
            {summary.totals.refunded_paise > 0 ? (
              <p className="font-mono text-mono-sm text-safety-red mt-1">
                {`Refunded ${formatInrFromPaise(summary.totals.refunded_paise)}`}
              </p>
            ) : null}
          </div>

          <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-md">
            <span className="font-label text-label-sm text-light-on-surface-variant">UPI</span>
            <p
              data-testid="billing-upi"
              className="font-headline text-headline-md text-safety-green mt-gutter-xs"
            >
              {formatInrFromPaise(summary.totals.upi_paise)}
            </p>
          </div>

          <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-md">
            <span className="font-label text-label-sm text-light-on-surface-variant">Cash</span>
            <p
              data-testid="billing-cash"
              className="font-headline text-headline-md text-light-on-surface mt-gutter-xs"
            >
              {formatInrFromPaise(summary.totals.cash_paise)}
            </p>
          </div>

          <div className="bg-light-surface border border-light-outline-variant rounded-lg p-gutter-md">
            <span className="font-label text-label-sm text-light-on-surface-variant">Pending</span>
            <p
              data-testid="billing-pending"
              className="font-headline text-headline-md text-safety-amber mt-gutter-xs"
            >
              {formatInrFromPaise(summary.totals.pending_paise)}
            </p>
          </div>
        </section>

        {/* Clean Daily Ledger (Stitch a6) */}
        <section
          aria-label="Daily invoices ledger"
          className="bg-light-surface border border-light-outline-variant rounded-lg overflow-hidden"
        >
          {summary.invoices.length === 0 ? (
            <div className="py-12 px-gutter-lg text-center">
              <p className="font-body text-body-md text-light-on-surface-variant">
                No invoices issued for {summary.date}.
              </p>
              <button
                type="button"
                onClick={() => void openBuilder()}
                className="mt-gutter-md min-h-[36px] px-gutter-md rounded bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-sm inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                Issue First Invoice
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-light-outline-variant">
                    <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant">
                      Token
                    </th>
                    <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                      Patient
                    </th>
                    <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                      Items
                    </th>
                    <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                      Amount
                    </th>
                    <th className="py-gutter-md px-gutter-md text-right font-label text-label-sm text-light-on-surface-variant">
                      Mode
                    </th>
                    <th className="py-gutter-md px-gutter-lg text-right font-label text-label-sm text-light-on-surface-variant print:hidden">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-light-outline-variant tabular-nums">
                  {summary.invoices.map((inv) => {
                    const gstTotal = inv.cgst_paise + inv.sgst_paise;
                    const badge = modeBadge(inv);
                    const canRefund =
                      summary.config.allow_refunds &&
                      inv.status !== 'due' &&
                      inv.remaining_paid_paise > 0;
                    return (
                      <tr key={inv.id} data-testid={`invoice-row-${inv.invoice_number}`}>
                        <td className="py-gutter-md px-gutter-lg font-mono text-mono-sm text-light-on-surface-variant whitespace-nowrap">
                          <div>
                            {inv.token_number ? `A-${inv.token_number}` : inv.invoice_number}
                          </div>
                          {inv.token_number ? (
                            <div className="text-[11px] opacity-80">{inv.invoice_number}</div>
                          ) : null}
                        </td>
                        <td className="py-gutter-md px-gutter-md">
                          <div className="font-label text-label-lg text-light-on-surface">
                            {inv.patient_name}
                          </div>
                          <div className="font-mono text-mono-sm text-light-on-surface-variant">
                            {formatDateTimeIst(inv.issued_at)}
                          </div>
                        </td>
                        <td className="py-gutter-md px-gutter-md font-body text-body-sm text-light-on-surface-variant">
                          {itemsSummary(inv)}
                        </td>
                        <td className="py-gutter-md px-gutter-md whitespace-nowrap">
                          <div className="font-label text-label-lg text-light-on-surface">
                            {formatInrFromPaise(inv.total_paise)}
                          </div>
                          {gstTotal > 0 ? (
                            <div className="font-mono text-[11px] text-light-on-surface-variant">
                              {`GST ${formatInrFromPaise(gstTotal)}`}
                            </div>
                          ) : null}
                        </td>
                        <td className="py-gutter-md px-gutter-md text-right whitespace-nowrap">
                          {inv.status === 'due' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSettleTarget(inv);
                                setSettleMethod('upi');
                                setSettleUpiRef('');
                              }}
                              className="px-gutter-sm py-gutter-xs rounded bg-safety-amber-bg text-on-safety-amber-bg font-label text-label-sm hover:opacity-90"
                            >
                              {`Collect ${formatInrFromPaise(inv.total_paise)}`}
                            </button>
                          ) : (
                            <span
                              className={`px-gutter-sm py-gutter-xs rounded-full font-label text-label-sm ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          )}
                        </td>
                        <td className="py-gutter-md px-gutter-lg text-right whitespace-nowrap print:hidden">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              aria-label={`Receipt for ${inv.invoice_number}`}
                              title="Receipt"
                              disabled={loadingReceipt}
                              onClick={() => void openReceipt(inv)}
                              className="w-8 h-8 rounded hover:bg-light-surface-container text-light-on-surface-variant inline-flex items-center justify-center"
                            >
                              <Printer className="w-4 h-4" aria-hidden="true" />
                            </button>
                            {summary.config.upi_vpa ? (
                              <button
                                type="button"
                                aria-label={`UPI QR for ${inv.invoice_number}`}
                                title="UPI QR"
                                onClick={() => openQrForInvoice(inv)}
                                className="w-8 h-8 rounded hover:bg-light-surface-container text-clinical-teal inline-flex items-center justify-center"
                              >
                                <QrCode className="w-4 h-4" aria-hidden="true" />
                              </button>
                            ) : null}
                            {canRefund ? (
                              <button
                                type="button"
                                aria-label={`Refund ${inv.invoice_number}`}
                                title="Refund"
                                onClick={() => {
                                  setRefundTarget(inv);
                                  setRefundAmountInr(
                                    paiseToDecimalRupees(inv.remaining_paid_paise),
                                  );
                                  setRefundMethod(inv.payment_method ?? 'cash');
                                  setRefundReason('');
                                  setRefundRef('');
                                }}
                                className="w-8 h-8 rounded hover:bg-light-surface-container text-safety-red inline-flex items-center justify-center"
                              >
                                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>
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

      {/* Itemized Invoice Builder Drawer */}
      {builderOpen ? (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex justify-end print:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="New itemized invoice"
          data-testid="invoice-builder-drawer"
        >
          <div className="w-full max-w-xl bg-light-surface h-full flex flex-col border-l border-light-outline-variant shadow-xl">
            <div className="px-gutter-xl py-gutter-md border-b border-light-outline-variant flex items-center justify-between">
              <h2 className="font-title text-title-md text-light-on-surface">
                New Itemized Invoice
              </h2>
              <button
                type="button"
                aria-label="Close invoice builder"
                onClick={() => setBuilderOpen(false)}
                className="w-8 h-8 rounded hover:bg-light-surface-container inline-flex items-center justify-center"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-gutter-xl py-gutter-lg flex flex-col gap-gutter-lg">
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Patient
                </span>
                <select
                  value={patientId}
                  onChange={(e) => setPatientId(e.target.value)}
                  className="min-h-[38px] px-2.5 rounded border border-light-outline-variant bg-light-surface text-body-md"
                >
                  <option value="">Select patient…</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} ({p.phone})
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-col gap-gutter-sm">
                <div className="flex items-center justify-between">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Line Items
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftLines((prev) => [
                        ...prev,
                        makeDraftLine(summary.config.default_gst_bps, prev.length),
                      ])
                    }
                    className="font-label text-label-sm text-clinical-teal hover:underline inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    Add item
                  </button>
                </div>

                {draftLines.map((line, idx) => (
                  <div
                    key={line.key}
                    className="p-gutter-sm rounded-lg border border-light-outline-variant bg-light-background flex flex-col gap-2"
                  >
                    <div className="flex items-center gap-2">
                      <select
                        aria-label={`Category for item ${idx + 1}`}
                        value={line.category}
                        onChange={(e) => {
                          const category = e.target.value as LineItemCategory;
                          setDraftLines((prev) =>
                            prev.map((x) => (x.key === line.key ? { ...x, category } : x)),
                          );
                        }}
                        className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                      >
                        <option value="consultation">Consult</option>
                        <option value="procedure">Procedure</option>
                        <option value="consumable">Consumable</option>
                        <option value="other">Other</option>
                      </select>
                      <input
                        type="text"
                        placeholder="Description"
                        aria-label={`Description for item ${idx + 1}`}
                        value={line.description}
                        onChange={(e) => {
                          const description = e.target.value;
                          setDraftLines((prev) =>
                            prev.map((x) => (x.key === line.key ? { ...x, description } : x)),
                          );
                        }}
                        className="flex-1 h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                      />
                      {draftLines.length > 1 ? (
                        <button
                          type="button"
                          aria-label={`Remove item ${idx + 1}`}
                          onClick={() =>
                            setDraftLines((prev) => prev.filter((x) => x.key !== line.key))
                          }
                          className="w-8 h-8 rounded hover:bg-safety-red-bg text-safety-red inline-flex items-center justify-center"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <label className="flex flex-col gap-0.5 text-[11px] text-light-on-surface-variant">
                        Qty
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={line.quantity}
                          onChange={(e) => {
                            const quantity = e.target.value;
                            setDraftLines((prev) =>
                              prev.map((x) => (x.key === line.key ? { ...x, quantity } : x)),
                            );
                          }}
                          className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[11px] text-light-on-surface-variant">
                        Rate (₹)
                        <input
                          type="text"
                          inputMode="decimal"
                          placeholder="500.00"
                          value={line.unitPriceInr}
                          onChange={(e) => {
                            const unitPriceInr = e.target.value;
                            setDraftLines((prev) =>
                              prev.map((x) => (x.key === line.key ? { ...x, unitPriceInr } : x)),
                            );
                          }}
                          className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[11px] text-light-on-surface-variant">
                        GST
                        <select
                          value={line.gstBps}
                          onChange={(e) => {
                            const gstBps = Number(e.target.value);
                            setDraftLines((prev) =>
                              prev.map((x) => (x.key === line.key ? { ...x, gstBps } : x)),
                            );
                          }}
                          className="h-9 px-2 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm"
                        >
                          {GST_SLAB_OPTIONS.map((slab) => (
                            <option key={slab.bps} value={slab.bps}>
                              {slab.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </div>
                ))}
              </div>

              {/* Totals Preview (strict integer paise) */}
              <div className="rounded-lg border border-light-outline-variant bg-light-background p-gutter-md flex flex-col gap-1.5 font-mono text-body-sm tabular-nums">
                <div className="flex justify-between text-light-on-surface-variant">
                  <span>Subtotal</span>
                  <span>{formatInrFromPaise(previewTotals.subtotal_paise)}</span>
                </div>
                <div className="flex justify-between text-light-on-surface-variant">
                  <span>CGST</span>
                  <span>{formatInrFromPaise(previewTotals.cgst_paise)}</span>
                </div>
                <div className="flex justify-between text-light-on-surface-variant">
                  <span>SGST</span>
                  <span>{formatInrFromPaise(previewTotals.sgst_paise)}</span>
                </div>
                <div className="flex justify-between font-semibold text-title-md text-light-on-surface border-t border-light-outline-variant pt-1.5 mt-1">
                  <span>Total</span>
                  <span>{formatInrFromPaise(previewTotals.total_paise)}</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Clinic GSTIN (optional)
                  </span>
                  <input
                    type="text"
                    maxLength={15}
                    placeholder="27ABCDE1234F1Z5"
                    value={gstinDraft}
                    onChange={(e) => setGstinDraft(e.target.value.toUpperCase())}
                    className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    Payment Status
                  </span>
                  <select
                    value={payMode}
                    onChange={(e) => setPayMode(e.target.value as 'due' | PaymentMethod)}
                    className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                  >
                    <option value="upi">Paid · UPI</option>
                    <option value="cash">Paid · Cash</option>
                    <option value="card">Paid · Card</option>
                    <option value="due">Leave Due</option>
                  </select>
                </label>
              </div>

              {payMode === 'upi' ? (
                <label className="flex flex-col gap-1">
                  <span className="font-label text-label-sm text-light-on-surface-variant">
                    UPI Reference (optional)
                  </span>
                  <input
                    type="text"
                    placeholder="UTR / transaction ref"
                    value={upiRefDraft}
                    onChange={(e) => setUpiRefDraft(e.target.value)}
                    className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm"
                  />
                </label>
              ) : null}

              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Note (optional)
                </span>
                <input
                  type="text"
                  maxLength={240}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                />
              </label>
            </div>

            <div className="px-gutter-xl py-gutter-md border-t border-light-outline-variant flex items-center justify-end gap-gutter-sm">
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="min-h-[38px] px-gutter-md rounded border border-light-outline-variant font-label text-label-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingInvoice}
                onClick={() => void handleCreateInvoice()}
                className="min-h-[38px] px-gutter-lg rounded bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-sm disabled:opacity-50"
              >
                {savingInvoice
                  ? 'Issuing…'
                  : `Issue ${formatInrFromPaise(previewTotals.total_paise)}`}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Settle Due Invoice Modal */}
      {settleTarget ? (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={`Collect payment for ${settleTarget.invoice_number}`}
        >
          <div className="w-full max-w-sm bg-light-surface rounded-lg border border-light-outline-variant p-gutter-lg flex flex-col gap-gutter-md shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="font-title text-title-md">
                Collect {formatInrFromPaise(settleTarget.total_paise)}
              </h2>
              <button
                type="button"
                aria-label="Close collect dialog"
                onClick={() => setSettleTarget(null)}
                className="w-8 h-8 rounded hover:bg-light-surface-container inline-flex items-center justify-center"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              {settleTarget.invoice_number} · {settleTarget.patient_name}
            </p>
            <div className="grid grid-cols-3 gap-2">
              {(['upi', 'cash', 'card'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setSettleMethod(m)}
                  className={`h-9 rounded border font-label text-label-sm uppercase ${
                    settleMethod === m
                      ? 'border-clinical-teal bg-light-primary-container text-light-on-primary-container'
                      : 'border-light-outline-variant text-light-on-surface'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
            {settleMethod === 'upi' ? (
              <input
                type="text"
                placeholder="UPI reference (optional)"
                value={settleUpiRef}
                onChange={(e) => setSettleUpiRef(e.target.value)}
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm"
              />
            ) : null}
            <div className="flex items-center justify-between gap-2 pt-1">
              {summary.config.upi_vpa ? (
                <button
                  type="button"
                  onClick={() => openQrForInvoice(settleTarget)}
                  className="text-clinical-teal font-label text-label-sm inline-flex items-center gap-1 hover:underline"
                >
                  <QrCode className="w-4 h-4" aria-hidden="true" />
                  Show UPI QR
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                disabled={settling}
                onClick={() => void handleSettleSubmit()}
                className="min-h-[36px] px-gutter-md rounded bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-sm disabled:opacity-50"
              >
                {settling ? 'Saving…' : 'Mark Paid'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Client-side UPI QR Modal (zero external CDN) */}
      {qrTarget ? (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="UPI QR code"
          data-testid="upi-qr-modal"
        >
          <div className="w-full max-w-sm bg-light-surface rounded-lg border border-light-outline-variant p-gutter-lg flex flex-col items-center gap-gutter-md shadow-xl">
            <div className="w-full flex items-center justify-between">
              <h2 className="font-title text-title-md">Scan to Pay (UPI)</h2>
              <button
                type="button"
                aria-label="Close UPI QR modal"
                onClick={() => setQrTarget(null)}
                className="w-8 h-8 rounded hover:bg-light-surface-container inline-flex items-center justify-center"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <UpiQrSvg
              value={qrTarget.upiUri}
              label={`UPI QR code for ${qrTarget.invoiceNumber} ${formatInrFromPaise(qrTarget.amountPaise)}`}
            />

            <div className="text-center tabular-nums">
              <p className="font-headline text-headline-md text-light-on-surface">
                {formatInrFromPaise(qrTarget.amountPaise)}
              </p>
              <p className="font-body text-body-sm text-light-on-surface-variant">
                {qrTarget.payeeName} · <span className="font-mono">{qrTarget.vpa}</span>
              </p>
              <p className="font-mono text-mono-sm text-light-on-surface-variant mt-0.5">
                {qrTarget.invoiceNumber}
              </p>
            </div>

            <div className="w-full flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyUri(qrTarget.upiUri)}
                className="flex-1 min-h-[36px] px-gutter-md rounded border border-light-outline-variant font-label text-label-sm inline-flex items-center justify-center gap-1.5 hover:bg-light-surface-container"
              >
                {copiedUri ? (
                  <>
                    <Check className="w-4 h-4 text-safety-green" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" aria-hidden="true" />
                    Copy URI
                  </>
                )}
              </button>
              <a
                href={qrTarget.upiUri}
                className="flex-1 min-h-[36px] px-gutter-md rounded bg-clinical-teal text-light-on-primary font-label text-label-sm inline-flex items-center justify-center hover:bg-clinical-teal-hover"
              >
                Open UPI App
              </a>
            </div>
          </div>
        </div>
      ) : null}

      {/* Printable GST Receipt Modal */}
      {receiptModal ? (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 print:static print:bg-transparent print:p-0"
          role="dialog"
          aria-modal="true"
          aria-label={`Receipt ${receiptModal.invoice.invoice_number}`}
          data-testid="receipt-modal"
        >
          <div className="w-full max-w-xl bg-light-surface rounded-lg border border-light-outline-variant p-gutter-xl flex flex-col gap-gutter-md shadow-xl print:border-0 print:shadow-none">
            <div className="flex items-start justify-between border-b border-light-outline-variant pb-gutter-md">
              <div>
                <h2 className="font-headline text-headline-md text-light-on-surface">
                  {receiptModal.clinic_name}
                </h2>
                {receiptModal.clinic_gstin ? (
                  <p className="font-mono text-mono-sm text-light-on-surface-variant">
                    GSTIN: {receiptModal.clinic_gstin}
                  </p>
                ) : null}
              </div>
              <div className="text-right font-mono text-mono-sm tabular-nums">
                <p className="font-semibold text-light-on-surface">
                  {receiptModal.invoice.invoice_number}
                </p>
                <p className="text-light-on-surface-variant">{receiptModal.invoice.invoice_date}</p>
              </div>
            </div>

            <div className="flex justify-between font-body text-body-sm">
              <div>
                <p className="text-light-on-surface-variant">Billed to</p>
                <p className="font-label text-label-lg text-light-on-surface">
                  {receiptModal.invoice.patient_name}
                </p>
                <p className="font-mono text-mono-sm text-light-on-surface-variant">
                  {receiptModal.invoice.patient_phone}
                </p>
              </div>
              <div className="text-right">
                <p className="text-light-on-surface-variant">Status</p>
                <p className="font-label text-label-lg uppercase">
                  {receiptModal.invoice.status.replace('_', ' ')}
                </p>
                {receiptModal.invoice.payment_method ? (
                  <p className="font-mono text-mono-sm text-light-on-surface-variant uppercase">
                    {receiptModal.invoice.payment_method}
                    {receiptModal.invoice.upi_reference
                      ? ` · ${receiptModal.invoice.upi_reference}`
                      : ''}
                  </p>
                ) : null}
              </div>
            </div>

            <table className="w-full text-left border-collapse tabular-nums font-body text-body-sm">
              <thead>
                <tr className="border-y border-light-outline-variant text-light-on-surface-variant font-label text-label-sm">
                  <th className="py-2 pr-2">Item</th>
                  <th className="py-2 px-2 text-right">Qty</th>
                  <th className="py-2 px-2 text-right">Taxable</th>
                  <th className="py-2 px-2 text-right">GST</th>
                  <th className="py-2 pl-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant/60">
                {receiptModal.line_items.map((li) => (
                  <tr key={li.id}>
                    <td className="py-2 pr-2">{li.description}</td>
                    <td className="py-2 px-2 text-right font-mono">{li.quantity}</td>
                    <td className="py-2 px-2 text-right font-mono">
                      {formatInrFromPaise(li.taxable_paise)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono">
                      {li.gst_bps > 0
                        ? `${formatInrFromPaise(li.cgst_paise + li.sgst_paise)} (${formatGstPercent(li.gst_bps)})`
                        : '—'}
                    </td>
                    <td className="py-2 pl-2 text-right font-mono font-medium">
                      {formatInrFromPaise(li.line_total_paise)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="ml-auto w-60 flex flex-col gap-1 font-mono text-body-sm tabular-nums">
              <div className="flex justify-between text-light-on-surface-variant">
                <span>Subtotal</span>
                <span>{formatInrFromPaise(receiptModal.invoice.subtotal_paise)}</span>
              </div>
              <div className="flex justify-between text-light-on-surface-variant">
                <span>CGST</span>
                <span>{formatInrFromPaise(receiptModal.invoice.cgst_paise)}</span>
              </div>
              <div className="flex justify-between text-light-on-surface-variant">
                <span>SGST</span>
                <span>{formatInrFromPaise(receiptModal.invoice.sgst_paise)}</span>
              </div>
              <div className="flex justify-between font-semibold text-title-md border-t border-light-outline-variant pt-1">
                <span>Grand Total</span>
                <span>{formatInrFromPaise(receiptModal.invoice.total_paise)}</span>
              </div>
              {receiptModal.invoice.refunded_paise > 0 ? (
                <div className="flex justify-between text-safety-red">
                  <span>Refunded</span>
                  <span>-{formatInrFromPaise(receiptModal.invoice.refunded_paise)}</span>
                </div>
              ) : null}
            </div>

            {receiptModal.refunds.length > 0 ? (
              <div className="border-t border-light-outline-variant pt-gutter-sm">
                <p className="font-label text-label-sm text-light-on-surface-variant mb-1">
                  Refund History
                </p>
                <ul className="flex flex-col gap-1 font-mono text-mono-sm">
                  {receiptModal.refunds.map((rf) => (
                    <li key={rf.id} className="flex justify-between">
                      <span>
                        {rf.reason} ({rf.method.toUpperCase()})
                      </span>
                      <span>-{formatInrFromPaise(rf.amount_paise)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-gutter-sm border-t border-light-outline-variant pt-gutter-md print:hidden">
              {receiptModal.upi_uri ? (
                <button
                  type="button"
                  onClick={() => openQrForInvoice(receiptModal.invoice)}
                  className="min-h-[36px] px-gutter-md rounded border border-clinical-teal text-clinical-teal font-label text-label-sm inline-flex items-center gap-1.5"
                >
                  <QrCode className="w-4 h-4" aria-hidden="true" />
                  UPI QR
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== 'undefined' && typeof window.print === 'function') {
                    window.print();
                  }
                }}
                className="min-h-[36px] px-gutter-md rounded bg-clinical-teal text-light-on-primary font-label text-label-sm inline-flex items-center gap-1.5 hover:bg-clinical-teal-hover"
              >
                <Printer className="w-4 h-4" aria-hidden="true" />
                Print Receipt
              </button>
              <button
                type="button"
                onClick={() => setReceiptModal(null)}
                className="min-h-[36px] px-gutter-md rounded border border-light-outline-variant font-label text-label-sm"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Refund Dialog */}
      {refundTarget ? (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4 print:hidden"
          role="dialog"
          aria-modal="true"
          aria-label={`Refund invoice ${refundTarget.invoice_number}`}
          data-testid="refund-dialog"
        >
          <div className="w-full max-w-md bg-light-surface rounded-lg border border-light-outline-variant p-gutter-lg flex flex-col gap-gutter-md shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="font-title text-title-md">
                Issue Refund · {refundTarget.invoice_number}
              </h2>
              <button
                type="button"
                aria-label="Close refund dialog"
                onClick={() => setRefundTarget(null)}
                className="w-8 h-8 rounded hover:bg-light-surface-container inline-flex items-center justify-center"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="rounded bg-light-background border border-light-outline-variant p-gutter-sm font-mono text-mono-sm tabular-nums flex justify-between">
              <span>Paid: {formatInrFromPaise(refundTarget.paid_paise)}</span>
              <span>Refundable: {formatInrFromPaise(refundTarget.remaining_paid_paise)}</span>
            </div>

            <div className="grid grid-cols-2 gap-gutter-sm">
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Amount (₹)
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={refundAmountInr}
                  onChange={(e) => setRefundAmountInr(e.target.value)}
                  className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-label text-label-sm text-light-on-surface-variant">
                  Method
                </span>
                <select
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)}
                  className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface text-body-sm"
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                  <option value="other">Other</option>
                </select>
              </label>
            </div>

            <label className="flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface-variant">Reason</span>
              <input
                type="text"
                maxLength={240}
                placeholder="e.g. Procedure cancelled"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface text-body-sm"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Reference (optional)
              </span>
              <input
                type="text"
                maxLength={80}
                value={refundRef}
                onChange={(e) => setRefundRef(e.target.value)}
                className="h-9 px-2.5 rounded border border-light-outline-variant bg-light-surface font-mono text-body-sm"
              />
            </label>

            <div className="flex items-center justify-end gap-gutter-sm pt-1">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="min-h-[36px] px-gutter-md rounded border border-light-outline-variant font-label text-label-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingRefund}
                onClick={() => void handleRefundSubmit()}
                className="min-h-[36px] px-gutter-md rounded bg-safety-red text-on-safety-red font-label text-label-sm disabled:opacity-50"
              >
                {savingRefund ? 'Refunding…' : 'Confirm Refund'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export default BillingPage;
