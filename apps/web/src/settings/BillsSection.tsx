import { billFileName, billText } from '@clinic-os/station/bills';
import { MessageLine, Table, WordAction } from '@clinic-os/ui';
import { useEffect, useState } from 'react';
import { fetchOwnerBills, type OwnerBillDto } from '../lib/owner-api';
import { day, rupees } from './money';

/** Every payment to AnAtom has a bill that the clinic's owner can download (T-183). */
export function BillsSection() {
  const [bills, setBills] = useState<OwnerBillDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [making, setMaking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    fetchOwnerBills().then(
      (next) => {
        if (!cancelled) setBills(next);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (failed) {
    return (
      <MessageLine tone="danger" lead="Your past bills did not load.">
        <WordAction onClick={() => setAttempt((n) => n + 1)}>Try again</WordAction>
      </MessageLine>
    );
  }
  if (!bills || bills.length === 0) return null;

  const download = async (bill: OwnerBillDto) => {
    setMaking(bill.id);
    setError(null);
    try {
      const { billPdf } = await import('../lib/bill-pdf');
      const url = URL.createObjectURL(await billPdf(billText(bill)));
      const link = document.createElement('a');
      link.href = url;
      link.download = billFileName(bill);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setError('The bill was not made. Try again.');
    } finally {
      setMaking(null);
    }
  };

  return (
    <section aria-label="Past bills" className="flex flex-col gap-3">
      <h2 className="text-soma-h2 font-semibold">Past bills</h2>
      {error ? <MessageLine tone="danger" lead={error} /> : null}
      <Table
        caption="One bill for each payment to AnAtom."
        rows={bills}
        rowKey={(b) => b.id}
        columns={[
          { id: 'day', header: 'Paid on', cell: (b) => day(b.paid_on) },
          { id: 'number', header: 'Bill', cell: (b) => b.number },
          {
            id: 'amount',
            header: 'Amount',
            cell: (b) =>
              b.cancelled_on ? (
                <>
                  <span className="line-through">{rupees(b.amount_paise)}</span>
                  <span className="block text-soma-muted">Cancelled</span>
                </>
              ) : (
                rupees(b.amount_paise)
              ),
          },
          {
            id: 'download',
            header: '',
            numeric: true,
            cell: (b) => (
              <WordAction
                aria-label={`Download bill ${b.number}`}
                disabled={making !== null}
                onClick={() => void download(b)}
              >
                {making === b.id ? 'Making it' : 'Download'}
              </WordAction>
            ),
          },
        ]}
      />
    </section>
  );
}
