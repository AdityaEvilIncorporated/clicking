import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { MessageLine, PAGE_ROWS, SkeletonRows, useShowMore, WordAction } from '@clinic-os/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatInrFromPaise, UuidParamSchema, type InvoiceStatus } from '../api/schemas';
import { fetchInvoiceReceipt, fetchPatientBills } from './api-client';
import { ReceiptDialog } from './ReceiptDialog';
import type { BillingReceiptDto, PatientBillDto } from './types';

const DAY = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const STATUS_WORDS: Record<InvoiceStatus, string> = {
  due: 'Not paid',
  part_paid: 'Partly paid',
  paid: 'Paid',
  partially_refunded: 'Partly refunded',
  refunded: 'Refunded',
  written_off: 'Written off',
};

/** Bills from before the feature was switched off. They can be read and printed, nothing else. */
export default function PastBills(props: DockSlotProps = {}) {
  const patientId = UuidParamSchema.safeParse(props.patientId);
  return patientId.success ? <Bills key={patientId.data} patientId={patientId.data} /> : null;
}

function Bills({ patientId }: { patientId: string }) {
  const [bills, setBills] = useState<PatientBillDto[] | null>(null);
  const [failed, setFailed] = useState<'list' | 'bill' | 'role' | null>(null);
  const [receipt, setReceipt] = useState<BillingReceiptDto | null>(null);
  /** The bill pressed last: a slower answer for another one is dropped. */
  const wanted = useRef<string | null>(null);
  const { shown, hasMore, showMore } = useShowMore(bills ?? []);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      setBills((await fetchPatientBills(patientId)).invoices);
    } catch (err) {
      setFailed(err instanceof Error && err.message === 'role_not_allowed' ? 'role' : 'list');
    }
  }, [patientId]);
  useEffect(() => void load(), [load]);

  const open = async (id: string) => {
    wanted.current = id;
    setFailed(null);
    try {
      const res = await fetchInvoiceReceipt(id);
      if (wanted.current === id) setReceipt(res.receipt);
    } catch {
      if (wanted.current === id) setFailed('bill');
    }
  };

  // Someone who never sees bills isn't told about them here either.
  if (failed === 'role') return null;
  return (
    <section aria-label="Past bills" className="flex flex-col gap-1 tabular-nums">
      <h3 className="text-soma-h2 font-semibold">Bills</h3>
      {failed === 'bill' && (
        <MessageLine tone="danger" lead="This bill could not be opened. Try again." />
      )}
      {failed === 'list' ? (
        <MessageLine tone="danger" lead="Past bills could not be loaded.">
          <WordAction onClick={() => void load()}>Try again</WordAction>
        </MessageLine>
      ) : !bills ? (
        <SkeletonRows rows={2} label="Loading past bills" />
      ) : bills.length === 0 ? (
        <p className="text-soma-muted">No bills were made.</p>
      ) : (
        <ul>
          {shown.map((b) => (
            <li key={b.id} className="border-b border-soma-row py-2">
              <div className="flex items-baseline justify-between gap-3">
                <WordAction
                  aria-label={`Open bill ${b.invoice_number}`}
                  onClick={() => void open(b.id)}
                >
                  {b.invoice_number}
                </WordAction>
                <span className="font-semibold">{formatInrFromPaise(b.total_paise)}</span>
              </div>
              <span className="block text-soma-sm text-soma-muted">
                {`${DAY.format(new Date(b.invoice_date))}, ${STATUS_WORDS[b.status]}`}
                {b.due_paise > 0 && b.paid_paise > 0
                  ? `, ${formatInrFromPaise(b.due_paise)} was still due`
                  : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {hasMore && <WordAction onClick={showMore}>Show {PAGE_ROWS} more</WordAction>}
      {receipt && (
        <ReceiptDialog
          receipt={receipt}
          onShowQr={() => undefined}
          onClose={() => setReceipt(null)}
        />
      )}
    </section>
  );
}
