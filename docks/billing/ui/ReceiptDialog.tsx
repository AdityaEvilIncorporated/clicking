import { Dialog, FilledButton, WordAction } from '@clinic-os/ui';
import { formatGstPercent, formatInrFromPaise, writtenOffPaise } from '../api/schemas';
import { Line } from './common';
import { METHOD_LABEL } from './money';
import type { BillingReceiptDto } from './types';

/** The printable GST receipt. */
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
  return (
    <Dialog
      open
      title={receipt.clinic_name || 'Receipt'}
      onClose={onClose}
      className="!w-[min(40rem,calc(100vw-2rem))] print:!static print:!max-h-none print:!w-full print:!overflow-visible print:!p-0 print:backdrop:!bg-transparent"
      actions={
        <div className="flex flex-wrap justify-end gap-x-6 print:hidden">
          {receipt.upi_uri ? <WordAction onClick={onShowQr}>UPI QR</WordAction> : null}
          <WordAction onClick={onClose}>Close</WordAction>
          <FilledButton onClick={() => window.print()}>Print Receipt</FilledButton>
        </div>
      }
    >
      <div data-testid="receipt-modal" className="flex flex-col gap-3 tabular-nums">
        <div className="flex flex-wrap justify-between gap-2">
          <div>
            {receipt.clinic_gstin ? <p>GSTIN: {receipt.clinic_gstin}</p> : null}
            <p className="text-soma-muted">Billed to</p>
            <p className="font-semibold">{invoice.patient_name}</p>
            <p className="text-soma-muted">{invoice.patient_phone}</p>
          </div>
          <div className="text-right">
            <p className="font-semibold">{invoice.invoice_number}</p>
            <p className="text-soma-muted">{invoice.invoice_date}</p>
            <p>Status: {invoice.status.replace('_', ' ')}</p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-right text-soma-sm">
            <thead>
              <tr className="text-soma-muted">
                <th className="bg-soma-wash p-1 text-left font-normal">Item</th>
                {['Qty', 'Taxable', 'GST', 'Total'].map((h) => (
                  <th key={h} className="bg-soma-wash p-1 font-normal">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {receipt.line_items.map((li) => (
                <tr key={li.id}>
                  <td className="border-b border-soma-row p-1 text-left">{li.description}</td>
                  <td className="border-b border-soma-row p-1">{li.quantity}</td>
                  <td className="border-b border-soma-row p-1">
                    {formatInrFromPaise(li.taxable_paise)}
                  </td>
                  <td className="border-b border-soma-row p-1">
                    {li.gst_bps > 0
                      ? `${formatInrFromPaise(li.cgst_paise + li.sgst_paise)} (${formatGstPercent(li.gst_bps)})`
                      : '—'}
                  </td>
                  <td className="border-b border-soma-row p-1 font-semibold">
                    {formatInrFromPaise(li.line_total_paise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="ml-auto w-full max-w-xs">
          <Line label="Subtotal" paise={invoice.subtotal_paise} />
          <Line label="CGST" paise={invoice.cgst_paise} />
          <Line label="SGST" paise={invoice.sgst_paise} />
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
      </div>
    </Dialog>
  );
}
