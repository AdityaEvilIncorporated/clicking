import { Table, WordAction } from '@clinic-os/ui';
import { formatInrFromPaise } from '../api/schemas';
import { itemsSummary, methodsUsed, netByMethod, netNotCash, tokenLabel } from './bills';
import { shortDay } from './common';
import type { BillingInvoiceDto, BillingSummaryDto } from './types';

const dash = (paise: number) => (paise === 0 ? '–' : formatInrFromPaise(paise));

function formatTimeIst(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** How the bill stands, in words under the patient's name. */
function statusLine(inv: BillingInvoiceDto, date: string): string {
  const parts: string[] = [];
  if (inv.status === 'refunded') parts.push('Refunded');
  else if (inv.status === 'partially_refunded') parts.push('Part refunded');
  if (inv.payments.length > 0) {
    parts.push(
      inv.due_paise > 0
        ? `${methodsUsed(inv)} ${formatInrFromPaise(inv.paid_paise)} paid`
        : methodsUsed(inv),
    );
  }
  const otherDays = new Set(
    [...inv.payments.map((p) => p.received_on), ...inv.refunds.map((r) => r.refunded_on)].filter(
      (day) => day !== date,
    ),
  );
  if (otherDays.size > 0) parts.push(`money moved ${[...otherDays].map(shortDay).join(', ')}`);
  return parts.join(', ');
}

/** The day's bills, what they add up to, and the money received that day. */
export function BillsView({
  summary,
  selectedId,
  onOpen,
  onNewBill,
}: {
  summary: BillingSummaryDto;
  selectedId: string | null;
  onOpen: (invoice: BillingInvoiceDto) => void;
  onNewBill: () => void;
}) {
  const { invoices, totals, date } = summary;
  const sum = (of: (inv: BillingInvoiceDto) => number) => invoices.reduce((n, i) => n + of(i), 0);
  const hasOther = invoices.some((i) => netByMethod(i, 'other') !== 0);
  const notCashLabel = hasOther ? 'UPI, card, other' : 'UPI, card';

  return (
    <div className="flex flex-col gap-4">
      {invoices.length === 0 ? (
        <div className="flex flex-col items-start gap-1">
          <p>No invoices issued for {date}.</p>
          <WordAction onClick={onNewBill} className="print:hidden">
            Issue First Invoice
          </WordAction>
        </div>
      ) : (
        <Table<BillingInvoiceDto>
          caption={`Bills of ${shortDay(date)}`}
          minWidth={640}
          rows={invoices}
          rowKey={(inv) => inv.id}
          columns={[
            {
              id: 'token',
              header: 'Token',
              cell: (inv) => (
                <span className="whitespace-nowrap">{tokenLabel(inv) || inv.invoice_number}</span>
              ),
            },
            {
              id: 'patient',
              header: 'Patient',
              cell: (inv) => (
                <span data-testid={`invoice-row-${inv.invoice_number}`} className="block">
                  <strong
                    className={`block text-soma-lg ${inv.id === selectedId ? 'font-bold text-soma-pen' : 'font-semibold'}`}
                  >
                    {inv.patient_name}
                  </strong>
                  <span className="block text-soma-sm text-soma-muted">{itemsSummary(inv)}</span>
                  <span className="block text-soma-sm text-soma-muted">
                    {tokenLabel(inv) ? `${inv.invoice_number}, ` : ''}
                    {formatTimeIst(inv.issued_at)}
                  </span>
                  <span className="block text-soma-sm">{statusLine(inv, date)}</span>
                </span>
              ),
            },
            {
              id: 'bill',
              header: 'Bill',
              numeric: true,
              cell: (inv) => {
                const gst = inv.cgst_paise + inv.sgst_paise;
                return (
                  <>
                    <span className="block">{formatInrFromPaise(inv.total_paise)}</span>
                    {gst > 0 ? (
                      <span className="block text-soma-sm text-soma-muted">{`GST ${formatInrFromPaise(gst)}`}</span>
                    ) : null}
                  </>
                );
              },
            },
            {
              id: 'cash',
              header: 'Cash',
              numeric: true,
              cell: (inv) => dash(netByMethod(inv, 'cash')),
            },
            {
              id: 'upi',
              header: notCashLabel,
              numeric: true,
              cell: (inv) => dash(netNotCash(inv)),
            },
            {
              id: 'due',
              header: 'Due',
              numeric: true,
              cell: (inv) =>
                inv.due_paise > 0 ? (
                  <strong className="font-semibold text-soma-amber">{dash(inv.due_paise)}</strong>
                ) : (
                  dash(0)
                ),
            },
            {
              id: 'action',
              header: 'Action',
              numeric: true,
              cell: (inv) =>
                inv.due_paise > 0 ? (
                  <WordAction onClick={() => onOpen(inv)} className="print:hidden">
                    {`Collect ${formatInrFromPaise(inv.due_paise)}`}
                  </WordAction>
                ) : (
                  <WordAction
                    aria-label={`Open ${inv.invoice_number}`}
                    onClick={() => onOpen(inv)}
                    className="print:hidden"
                  >
                    Open
                  </WordAction>
                ),
            },
          ]}
        />
      )}

      <section aria-label="Billing totals" className="bg-soma-band px-3 py-3 tabular-nums">
        <h2 className="font-semibold">These bills</h2>
        <dl className="flex flex-wrap gap-x-8 gap-y-1">
          {[
            { id: 'bills-total', label: 'Bill', paise: sum((i) => i.total_paise) },
            { id: 'bills-cash', label: 'Cash', paise: sum((i) => netByMethod(i, 'cash')) },
            { id: 'bills-not-cash', label: notCashLabel, paise: sum(netNotCash) },
          ].map((t) => (
            <div key={t.id} className="flex gap-2">
              <dt className="text-soma-muted">{t.label}</dt>
              <dd data-testid={t.id} className="font-semibold">
                {formatInrFromPaise(t.paise)}
              </dd>
            </div>
          ))}
          <div className="flex gap-2">
            <dt className="text-soma-muted">Due</dt>
            <dd data-testid="billing-pending" className="font-semibold text-soma-amber">
              {formatInrFromPaise(summary.outstanding_paise)}
            </dd>
          </div>
        </dl>
        <h2 className="mt-3 font-semibold">Received on {shortDay(date)}</h2>
        <dl className="flex flex-wrap gap-x-8 gap-y-1">
          {(
            [
              ['billing-total', 'Total', totals.all.net_paise],
              ['billing-cash', 'Cash', totals.cash.net_paise],
              ['billing-upi', 'UPI', totals.upi.net_paise],
              ['billing-card', 'Card', totals.card.net_paise],
              ...(totals.other.net_paise !== 0
                ? ([['billing-other', 'Other', totals.other.net_paise]] as const)
                : []),
            ] as const
          ).map(([id, label, paise]) => (
            <div key={id} className="flex gap-2">
              <dt className="text-soma-muted">{label}</dt>
              <dd data-testid={id} className="font-semibold">
                {formatInrFromPaise(paise)}
              </dd>
            </div>
          ))}
        </dl>
        {totals.all.refunded_paise > 0 ? (
          <p className="text-soma-red">{`After ${formatInrFromPaise(totals.all.refunded_paise)} refunded`}</p>
        ) : null}
      </section>
    </div>
  );
}
