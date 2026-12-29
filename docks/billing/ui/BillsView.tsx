import { Table, WordAction } from '@clinic-os/ui';
import { formatInrFromPaise, writtenOffPaise } from '../api/schemas';
import { itemsSummary, methodsUsed, netByMethod, netNotCash, tokenLabel } from './bills';
import { shortDay } from './common';
import type { BillingInvoiceDto, BillingSummaryDto, UnbilledVisitDto } from './types';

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
  else if (inv.status === 'written_off') {
    parts.push(`${formatInrFromPaise(writtenOffPaise(inv))} written off`);
  }
  if (inv.payments.length > 0) {
    parts.push(
      inv.paid_paise < inv.total_paise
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
  doctorFilter = 'all',
  selectedId,
  onOpen,
  onNewBill,
  onBillVisit,
  onDay,
}: {
  summary: BillingSummaryDto;
  doctorFilter?: string;
  selectedId: string | null;
  onOpen: (invoice: BillingInvoiceDto) => void;
  onNewBill: () => void;
  onBillVisit: (visit: UnbilledVisitDto) => void;
  onDay: (date: string) => void;
}) {
  const { totals, date } = summary;
  const invoices =
    doctorFilter === 'all'
      ? summary.invoices
      : doctorFilter === 'unassigned'
        ? summary.invoices.filter((i) => !i.doctor_id)
        : summary.invoices.filter((i) => i.doctor_id === doctorFilter);
  const sum = (of: (inv: BillingInvoiceDto) => number) => invoices.reduce((n, i) => n + of(i), 0);
  const hasOther = invoices.some((i) => netByMethod(i, 'other') !== 0);
  const writtenOff = sum(writtenOffPaise);
  const unbilled = (summary.unbilled_visits ?? []).filter((v) =>
    doctorFilter === 'all'
      ? true
      : doctorFilter === 'unassigned'
        ? !v.doctor_id
        : v.doctor_id === doctorFilter,
  );
  const byDoctor = summary.by_doctor ?? [];
  const showByDoctor =
    doctorFilter === 'all' &&
    (byDoctor.length > 1 || ((summary.doctors?.length ?? 0) > 1 && byDoctor.length > 0));
  const earlierDue = summary.earlier_due ?? [];
  const earlierUnbilled = summary.earlier_unbilled ?? [];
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
                    {inv.patient_code ? `${inv.patient_code}, ` : ''}
                    {tokenLabel(inv) ? `${inv.invoice_number}, ` : ''}
                    {formatTimeIst(inv.issued_at)}
                    {inv.doctor_name
                      ? ` · ${inv.doctor_name}${inv.doctor_cabin ? ` (${inv.doctor_cabin})` : ''}`
                      : ''}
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

      {unbilled.length > 0 ? (
        <section aria-label="Visits without a bill">
          <h2 className="font-semibold">Visits without a bill</h2>
          <ul>
            {unbilled.map((v) => (
              <li
                key={v.encounter_id}
                className="flex flex-wrap items-center justify-between gap-x-6 border-b border-soma-row"
              >
                <span>{`Token ${v.token_number}, ${v.patient_name}`}</span>
                <WordAction
                  aria-label={`Make a bill for ${v.patient_name}`}
                  className="print:hidden"
                  onClick={() => onBillVisit(v)}
                >
                  Make bill
                </WordAction>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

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
              {formatInrFromPaise(
                doctorFilter === 'all' ? summary.outstanding_paise : sum((i) => i.due_paise),
              )}
            </dd>
          </div>
          {writtenOff > 0 ? (
            <div className="flex gap-2">
              <dt className="text-soma-muted">Written off</dt>
              <dd data-testid="bills-written-off" className="font-semibold">
                {formatInrFromPaise(writtenOff)}
              </dd>
            </div>
          ) : null}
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
        {showByDoctor ? (
          <div className="mt-3 border-t border-soma-row pt-2">
            <h2 className="font-semibold">By doctor</h2>
            <ul className="mt-1 flex flex-col gap-1">
              {byDoctor.map((d) => (
                <li
                  key={d.doctor_id ?? 'unassigned'}
                  className="flex flex-wrap justify-between gap-x-6 text-soma-sm"
                >
                  <span>
                    <strong className="font-semibold">{d.doctor_name}</strong>
                    {` · ${d.bill_count} ${d.bill_count === 1 ? 'bill' : 'bills'}`}
                  </span>
                  <span>
                    {`Billed ${formatInrFromPaise(d.billed_paise)} · Collected ${formatInrFromPaise(d.collected_paise)}`}
                    {d.due_paise > 0 ? ` · Due ${formatInrFromPaise(d.due_paise)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      {earlierDue.length > 0 ? (
        <section aria-label="Still due from earlier days">
          <h2 className="font-semibold">
            {`Still due from earlier days, ${formatInrFromPaise(
              earlierDue.reduce((n, d) => n + d.due_paise, 0),
            )}`}
          </h2>
          <ul className="flex flex-wrap gap-x-6">
            {earlierDue.map((d) => (
              <li key={d.date}>
                <WordAction onClick={() => onDay(d.date)}>
                  {`${shortDay(d.date)}, ${formatInrFromPaise(d.due_paise)}`}
                </WordAction>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {earlierUnbilled.length > 0 ? (
        <section aria-label="Earlier visits without a bill">
          <h2 className="font-semibold">Earlier visits without a bill</h2>
          <ul className="flex flex-wrap gap-x-6">
            {earlierUnbilled.map((d) => (
              <li key={d.date}>
                <WordAction onClick={() => onDay(d.date)}>
                  {`${shortDay(d.date)}, ${d.visits} ${d.visits === 1 ? 'visit' : 'visits'}`}
                </WordAction>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
