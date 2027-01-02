import { Table, WordAction } from '@clinic-os/ui';
import { Loaded, SomaPage } from '../../components/SomaPage';
import { listClinicAccounts, type AdminClinicAccount } from '../../lib/admin-api';
import { useLoad } from '../../lib/use-load';
import { AutopayOverview } from './AutopayOverview';
import { PaymentList } from './PaymentList';
import { dayWords, rupees } from './words';

export function Overdue({ account }: { account: AdminClinicAccount }) {
  if (account.overdue_paise === 0 || !account.overdue_since) return <>Nothing overdue</>;
  return (
    <strong className="font-semibold text-soma-amber">
      {rupees(account.overdue_paise)} overdue since {dayWords(account.overdue_since)}
    </strong>
  );
}

/** Money an earlier start date left unpaid. It is not in the dues, so it is said in words. */
export function UnpaidBefore({ account }: { account: AdminClinicAccount }) {
  if (account.unpaid_before_paise === 0 || !account.schedule_from) return null;
  return (
    <span className="block text-soma-amber">
      {rupees(account.unpaid_before_paise)} was left unpaid before the new start on{' '}
      {dayWords(account.schedule_from)}. It is not in the dues.
    </span>
  );
}

export function NextDue({ account }: { account: AdminClinicAccount }) {
  if (!account.next_due_on) return <>Nothing coming up</>;
  return (
    <>
      {rupees(account.next_due_paise)} on {dayWords(account.next_due_on)}
      {account.due_soon && <span className="block text-soma-amber">Due soon</span>}
    </>
  );
}

export function PaymentsPage({ onOpen }: { onOpen: (clinicId: string) => void }) {
  const { data, failed, reload } = useLoad(listClinicAccounts);
  return (
    <SomaPage title="Payments" intro="What clinics have paid AnAtom, and what they still owe.">
      <PaymentList onOpen={onOpen} />
      <h2 className="text-soma-h2 font-semibold">What each clinic owes</h2>
      <Loaded label="Loading payments" data={data} failed={failed} onRetry={() => void reload()}>
        {({ clinics }) =>
          clinics.length === 0 ? (
            <p className="text-soma-muted">There are no clinics yet.</p>
          ) : (
            <Table
              caption="Clinics and what they owe"
              rows={clinics}
              rowKey={(a) => a.clinic_id}
              minWidth={620}
              columns={[
                {
                  id: 'clinic',
                  header: 'Clinic',
                  cell: (a) => (
                    <>
                      <strong className="font-semibold">{a.clinic_name}</strong>
                      {a.clinic_city && (
                        <span className="block text-soma-muted">{a.clinic_city}</span>
                      )}
                    </>
                  ),
                },
                {
                  id: 'overdue',
                  header: 'Overdue',
                  cell: (a) => (
                    <>
                      <Overdue account={a} />
                      <UnpaidBefore account={a} />
                    </>
                  ),
                },
                { id: 'next', header: 'Next due', cell: (a) => <NextDue account={a} /> },
                {
                  id: 'open',
                  header: '',
                  numeric: true,
                  cell: (a) => (
                    <WordAction
                      aria-label={`Open payments of ${a.clinic_name}`}
                      onClick={() => onOpen(a.clinic_id)}
                    >
                      Open
                    </WordAction>
                  ),
                },
              ]}
            />
          )
        }
      </Loaded>
      <AutopayOverview onOpen={onOpen} />
    </SomaPage>
  );
}
