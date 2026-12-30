import { Dialog, FilledButton, WordAction, billWhatsAppUrl } from '@clinic-os/ui';
import {
  formatGstPercent,
  formatInrFromPaise,
  rupeesInWords,
  writtenOffPaise,
} from '../api/schemas';
import { Line } from './common';
import { METHOD_LABEL } from './money';
import type { BillingReceiptDto } from './types';

/** The printable hospital-grade Tax Invoice / Payment Receipt. */
export function ReceiptDialog({
  receipt,
  onShowQr,
  onClose,
}: {
  receipt: BillingReceiptDto;
  onShowQr: () => void;
  onClose: () => void;
}) {
  const { invoice } = receipt;
  const totalGst = invoice.cgst_paise + invoice.sgst_paise;
  const hasGst =
    totalGst > 0 ||
    Boolean(receipt.clinic_gstin) ||
    receipt.line_items.some((li) => li.gst_bps > 0);
  const showGstColumns = receipt.line_items.some((li) => li.gst_bps > 0);
  const chat = billWhatsAppUrl(receipt.clinic_name, invoice);
  const docTitle = hasGst ? 'TAX INVOICE' : 'PAYMENT RECEIPT';

  return (
    <Dialog
      open
      title={receipt.clinic_name || 'Receipt'}
      onClose={onClose}
      className="!w-[min(44rem,calc(100vw-2rem))] print:!static print:!max-h-none print:!w-full print:!overflow-visible print:!p-0 print:backdrop:!bg-transparent"
      actions={
        <div className="flex flex-wrap justify-end gap-x-6 print:hidden">
          {receipt.upi_uri ? <WordAction onClick={onShowQr}>UPI QR</WordAction> : null}
          {chat ? (
            <a
              href={chat}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center font-semibold text-soma-pen underline-offset-4 hover:underline md:min-h-[40px]"
            >
              Send on WhatsApp
            </a>
          ) : null}
          <WordAction onClick={onClose}>Close</WordAction>
          <FilledButton onClick={() => window.print()}>Print Receipt</FilledButton>
        </div>
      }
    >
      <div data-testid="receipt-modal" className="flex flex-col gap-4 tabular-nums">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b-2 border-soma-pen pb-3">
          <div>
            <p className="text-soma-sm font-semibold uppercase tracking-wide text-soma-pen">
              {docTitle}
            </p>
            {receipt.clinic_gstin ? (
              <p className="text-soma-sm text-soma-muted">GSTIN: {receipt.clinic_gstin}</p>
            ) : null}
            <p className="mt-2 text-soma-sm text-soma-muted">Billed to</p>
            <p className="font-semibold">{invoice.patient_name}</p>
            {invoice.patient_code ? (
              <p className="text-soma-sm tabular-nums text-soma-muted">
                {`Patient ID: ${invoice.patient_code}`}
              </p>
            ) : null}
            <p className="text-soma-sm text-soma-muted">{invoice.patient_phone}</p>
            {invoice.doctor_name ? (
              <p className="text-soma-sm text-soma-muted">
                {`Doctor: ${invoice.doctor_name}${invoice.doctor_cabin ? ` (${invoice.doctor_cabin})` : ''}`}
              </p>
            ) : null}
          </div>
          <div className="text-right">
            <p className="font-semibold">{invoice.invoice_number}</p>
            <p className="text-soma-sm text-soma-muted">{invoice.invoice_date}</p>
            <p className="text-soma-sm">Status: {invoice.status.replace('_', ' ')}</p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-right text-soma-sm">
            <thead>
              <tr className="text-soma-muted">
                <th className="bg-soma-wash p-1.5 text-left font-normal">Item</th>
                <th className="bg-soma-wash p-1.5 font-normal">Qty</th>
                <th className="bg-soma-wash p-1.5 font-normal">Rate</th>
                {showGstColumns ? (
                  <>
                    <th className="bg-soma-wash p-1.5 font-normal">Taxable</th>
                    <th className="bg-soma-wash p-1.5 font-normal">CGST</th>
                    <th className="bg-soma-wash p-1.5 font-normal">SGST</th>
                  </>
                ) : null}
                <th className="bg-soma-wash p-1.5 font-normal">Total</th>
              </tr>
            </thead>
            <tbody>
              {receipt.line_items.map((li) => (
                <tr key={li.id}>
                  <td className="border-b border-soma-row p-1.5 text-left">
                    {li.description}
                    {showGstColumns && li.gst_bps > 0 ? (
                      <span className="ml-1 text-soma-muted">({formatGstPercent(li.gst_bps)})</span>
                    ) : null}
                  </td>
                  <td className="border-b border-soma-row p-1.5">{li.quantity}</td>
                  <td className="border-b border-soma-row p-1.5">
                    {formatInrFromPaise(li.unit_price_paise)}
                  </td>
                  {showGstColumns ? (
                    <>
                      <td className="border-b border-soma-row p-1.5">
                        {formatInrFromPaise(li.taxable_paise)}
                      </td>
                      <td className="border-b border-soma-row p-1.5">
                        {li.cgst_paise > 0 ? formatInrFromPaise(li.cgst_paise) : '—'}
                      </td>
                      <td className="border-b border-soma-row p-1.5">
                        {li.sgst_paise > 0 ? formatInrFromPaise(li.sgst_paise) : '—'}
                      </td>
                    </>
                  ) : null}
                  <td className="border-b border-soma-row p-1.5 font-semibold">
                    {formatInrFromPaise(li.line_total_paise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-[12rem] flex-1 text-soma-sm">
            <p className="text-soma-muted">Amount in words</p>
            <p className="font-semibold text-soma-ink">{rupeesInWords(invoice.total_paise)}</p>
            {invoice.note ? <p className="mt-2 text-soma-muted">Note: {invoice.note}</p> : null}
          </div>

          <div className="w-full max-w-xs">
            <Line label="Subtotal" paise={invoice.subtotal_paise} />
            {totalGst > 0 ? (
              <>
                <Line label="CGST" paise={invoice.cgst_paise} />
                <Line label="SGST" paise={invoice.sgst_paise} />
              </>
            ) : null}
            <Line label="Grand Total" paise={invoice.total_paise} strong />
            {receipt.payments.map((p) => (
              <Line
                key={p.id}
                label={`Paid, ${METHOD_LABEL[p.method]}${
                  p.received_on === invoice.invoice_date ? '' : ` on ${p.received_on}`
                }${p.reference ? ` (${p.reference})` : ''}`}
                paise={p.amount_paise}
              />
            ))}
            {invoice.due_paise > 0 ? (
              <div className="font-semibold text-soma-amber">
                <Line label="Still due" paise={invoice.due_paise} />
              </div>
            ) : null}
            {writtenOffPaise(invoice) > 0 ? (
              <Line label="Written off" paise={writtenOffPaise(invoice)} />
            ) : null}
            {invoice.refunded_paise > 0 ? (
              <div className="text-soma-red">
                <Line label="Refunded" paise={-invoice.refunded_paise} />
              </div>
            ) : null}
          </div>
        </div>

        {receipt.refunds.length > 0 ? (
          <div>
            <p className="font-semibold">Refund History</p>
            {receipt.refunds.map((rf) => (
              <Line
                key={rf.id}
                label={`${rf.reason} (${METHOD_LABEL[rf.method]})`}
                paise={-rf.amount_paise}
              />
            ))}
          </div>
        ) : null}

        <p className="border-t border-soma-row pt-2 text-center text-soma-sm text-soma-muted">
          Computer-generated {hasGst ? 'tax invoice' : 'receipt'} — no signature required.
        </p>
      </div>
    </Dialog>
  );
}
