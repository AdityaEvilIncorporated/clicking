import { useState } from 'react';
import { Choice, Table, WordAction } from '@clinic-os/ui';
import { Loaded } from '../../components/SomaPage';
import { listEveryPayment, type AdminPaymentRow } from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { dayWords, METHOD_WORDS, PAYMENT_STATUS_WORDS, rupees } from './words';

type Shown = 'all' | 'unpaid' | 'paid';
const isPaid = (p: AdminPaymentRow) => p.status === 'paid';

function Status({ payment: p }: { payment: AdminPaymentRow }) {
  const tone = {
    paid: 'text-soma-ink',
    reversed: 'text-soma-muted',
    late: 'text-soma-red',
    due: '',
    started: 'text-soma-amber',
    not_finished: 'text-soma-muted',
    failed: 'text-soma-red',
  }[p.status];
  return (
    <>
      <strong className={`font-semibold ${tone}`}>{PAYMENT_STATUS_WORDS[p.status]}</strong>
      {p.started_on && (
        <span className="block text-soma-amber">
          Payment page opened on {dayWords(p.started_on)}, no money came in
        </span>
      )}
      {p.closed && <span className="block text-soma-muted">Soma is closed until this is paid</span>}
      {p.practice && <span className="block text-soma-muted">Practice, no money moves</span>}
    </>
  );
}

/** Every payment of every clinic, and whether the money is there (T-189). */
export function PaymentList({ onOpen }: { onOpen: (clinicId: string) => void }) {
  const { data, failed, reload } = useLoad(listEveryPayment);
  const [shown, setShown] = useState<Shown>('all');
  return (
    <section aria-label="Every payment" className="flex flex-col gap-3">
      <h2 className="text-soma-h2 font-semibold">Every payment</h2>
      <Loaded
        label="Loading every payment"
        data={data}
        failed={failed}
        onRetry={() => void reload()}
      >
        {({ totals, payments }) => {
          const paid = payments.filter(isPaid);
          // A reversed payment is neither: it was a wrong entry or went back.
          const unpaid = payments.filter((p) => !isPaid(p) && p.status !== 'reversed');
          const rows = { all: payments, unpaid, paid }[shown];
          return (
            <>
              <dl className="grid gap-4 bg-soma-wash px-4 py-3 tabular-nums sm:grid-cols-3">
                {(
                  [
                    ['Received this month', totals.received_this_month_paise],
                    ['Late', totals.late_paise],
                    ['Due within 7 days', totals.due_soon_paise],
                  ] as const
                ).map(([name, paise]) => (
                  <div key={name}>
                    <dt className="text-soma-sm text-soma-muted">{name}</dt>
                    <dd className="text-soma-lg font-semibold">{rupees(paise)}</dd>
                  </div>
                ))}
              </dl>
              <Choice<Shown>
                label="Show"
                value={shown}
                onChange={setShown}
                options={[
                  { value: 'all', label: `All (${payments.length})` },
                  { value: 'unpaid', label: `Not paid (${unpaid.length})` },
                  { value: 'paid', label: `Paid (${paid.length})` },
                ]}
              />
              {rows.length === 0 ? (
                <p className="text-soma-muted">Nothing here.</p>
              ) : (
                <Table
                  key={shown}
                  caption="Every payment and whether it is paid"
                  rows={rows}
                  rowKey={(p) => p.id}
                  minWidth={720}
                  columns={[
                    {
                      id: 'clinic',
                      header: 'Clinic',
                      cell: (p) => (
                        <WordAction onClick={() => onOpen(p.clinic_id)}>{p.clinic_name}</WordAction>
                      ),
                    },
                    { id: 'amount', header: 'Amount', cell: (p) => rupees(p.amount_paise) },
                    { id: 'status', header: 'Paid?', cell: (p) => <Status payment={p} /> },
                    { id: 'on', header: 'Date', cell: (p) => dayWords(p.on) },
                    {
                      id: 'method',
                      header: 'How',
                      cell: (p) =>
                        p.method && (
                          <>
                            {METHOD_WORDS[p.method]}
                            {p.reference && (
                              <span className="block break-all text-soma-sm text-soma-muted">
                                {p.reference}
                              </span>
                            )}
                          </>
                        ),
                    },
                  ]}
                />
              )}
            </>
          );
        }}
      </Loaded>
    </section>
  );
}
