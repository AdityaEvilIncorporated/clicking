import { useCallback, useState } from 'react';
import { FilledButton, MessageLine, Table, WordAction } from '@clinic-os/ui';
import { Loaded, SomaPage } from '../../components/SomaPage';
import { getClinicPayments, sendBillAgain, type AdminPayment } from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { AutopaySection } from './AutopaySection';
import { NextDue, Overdue, UnpaidBefore } from './PaymentsPage';
import { RecordPaymentDialog } from './RecordPaymentDialog';
import { ReversePaymentDialog } from './ReversePaymentDialog';
import { billWords, dayWords, METHOD_WORDS, rupees } from './words';

export function ClinicPaymentsPage({ clinicId, onBack }: { clinicId: string; onBack: () => void }) {
  const load = useCallback(() => getClinicPayments(clinicId), [clinicId]);
  const { data, failed, reload } = useLoad(load);
  const [recording, setRecording] = useState(false);
  const [reversing, setReversing] = useState<AdminPayment | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const finish = (message: string) => {
    setRecording(false);
    setReversing(null);
    setDone(message);
    setProblem(null);
    void reload();
  };
  const sendAgain = async (payment: AdminPayment) => {
    setDone(null);
    setProblem(null);
    try {
      await sendBillAgain(clinicId, payment.id);
      finish(`Bill ${payment.bill?.number ?? ''} goes out by email in a minute or two.`);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'The bill was not sent. Try again.');
    }
  };

  return (
    <SomaPage
      title={data ? data.account.clinic_name : 'Payments'}
      intro="Charges are counted from the deal’s start date, or the day after the trial."
      action={
        <>
          <WordAction onClick={onBack}>All clinics</WordAction>
          <FilledButton onClick={() => setRecording(true)}>Record a payment</FilledButton>
        </>
      }
    >
      {done && <MessageLine lead="Done.">{done}</MessageLine>}
      {problem && <MessageLine tone="danger" lead={problem} />}
      <Loaded label="Loading payments" data={data} failed={failed} onRetry={() => void reload()}>
        {({ account, payments }) => (
          <>
            <dl className="grid gap-4 bg-soma-wash px-4 py-3 tabular-nums sm:grid-cols-3">
              <div>
                <dt className="text-soma-sm text-soma-muted">Overdue</dt>
                <dd>
                  <Overdue account={account} />
                  <UnpaidBefore account={account} />
                </dd>
              </div>
              <div>
                <dt className="text-soma-sm text-soma-muted">Next due</dt>
                <dd>
                  <NextDue account={account} />
                </dd>
              </div>
              <div>
                <dt className="text-soma-sm text-soma-muted">Paid ahead</dt>
                <dd>{account.credit_paise > 0 ? rupees(account.credit_paise) : 'Nothing'}</dd>
              </div>
            </dl>
            <AutopaySection clinicId={clinicId} onChanged={() => void reload()} />
            <h2 className="text-soma-h2 font-semibold">Payments</h2>
            {payments.some((p) => p.bill?.no_details) && (
              <MessageLine tone="danger" lead="Bills are waiting for AnAtom’s details.">
                Fill them in on the clinic’s page, under Deal and billing, Agreement. Then the bills
                go out.
              </MessageLine>
            )}
            {payments.length === 0 ? (
              <p className="text-soma-muted">No payments recorded yet.</p>
            ) : (
              <Table
                caption="Payments. A wrong entry is reversed, and nothing is deleted."
                rows={payments}
                rowKey={(p) => p.id}
                minWidth={860}
                columns={[
                  { id: 'date', header: 'Date', cell: (p) => dayWords(p.paid_on) },
                  {
                    id: 'amount',
                    header: 'Amount',
                    cell: (p) =>
                      p.reverses_id ? (
                        `Reversal of ${rupees(p.amount_paise)}`
                      ) : (
                        <>
                          <span className={p.reversed ? 'line-through' : undefined}>
                            {rupees(p.amount_paise)}
                          </span>
                          {p.reversed && <span className="block text-soma-muted">Reversed</span>}
                        </>
                      ),
                  },
                  { id: 'method', header: 'Method', cell: (p) => METHOD_WORDS[p.method] },
                  { id: 'reference', header: 'Reference', cell: (p) => p.reference ?? '' },
                  { id: 'note', header: 'Note', cell: (p) => p.note ?? '' },
                  {
                    id: 'bill',
                    header: 'Bill',
                    cell: (p) =>
                      p.bill && (
                        <>
                          <span className="block whitespace-nowrap">{p.bill.number}</span>
                          <span className="block text-soma-muted">{billWords(p.bill)}</span>
                          {!p.bill.no_details && (!p.bill.mail || p.bill.mail_tries > 0) && (
                            <WordAction
                              aria-label={`Email bill ${p.bill.number}`}
                              onClick={() => void sendAgain(p)}
                            >
                              {p.bill.mailed_at ? 'Email again' : 'Email it'}
                            </WordAction>
                          )}
                        </>
                      ),
                  },
                  {
                    id: 'reverse',
                    header: '',
                    numeric: true,
                    cell: (p) =>
                      p.reverses_id || p.reversed ? null : (
                        <WordAction
                          aria-label={`Reverse ${rupees(p.amount_paise)} of ${dayWords(p.paid_on)}`}
                          onClick={() => setReversing(p)}
                        >
                          Reverse
                        </WordAction>
                      ),
                  },
                ]}
              />
            )}
          </>
        )}
      </Loaded>
      {recording && (
        <RecordPaymentDialog
          clinicId={clinicId}
          onClose={() => setRecording(false)}
          onDone={finish}
        />
      )}
      {reversing && (
        <ReversePaymentDialog
          clinicId={clinicId}
          payment={reversing}
          onClose={() => setReversing(null)}
          onDone={finish}
        />
      )}
    </SomaPage>
  );
}
