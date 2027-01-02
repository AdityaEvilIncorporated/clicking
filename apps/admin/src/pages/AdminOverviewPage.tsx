import { useEffect, useState, type ReactNode } from 'react';
import { FilledButton, LongList, SkeletonRows, WordAction } from '@clinic-os/ui';
import {
  formatInrPaise,
  getAdminOverview,
  resolveAdminRequest,
  type AdminOverviewResponse,
} from '../lib/admin-api';
import { Facts, Heading, Problem } from '../components/bits';
import { SomaPage } from '../components/SomaPage';
import { dayWords, rupees } from './payments/words';

export interface AdminOverviewPageProps {
  initialData?: AdminOverviewResponse;
  onNavigate: (path: string) => void;
  onOpenOnboard: () => void;
}

export function AdminOverviewPage({
  initialData,
  onNavigate,
  onOpenOnboard,
}: AdminOverviewPageProps) {
  const [data, setData] = useState<AdminOverviewResponse | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      setData(await getAdminOverview());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load overview');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialData) void refresh();
  }, [initialData]);

  async function quickApprove(requestId: string) {
    setBusyId(requestId);
    try {
      await resolveAdminRequest(requestId, { decision: 'approve_included' });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to approve request');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <SomaPage
      title="Overview"
      action={<FilledButton onClick={onOpenOnboard}>Add clinic</FilledButton>}
    >
      <Problem text={error} onRetry={() => void refresh()} />
      {loading && !data ? (
        <SkeletonRows label="Loading the overview" rows={6} />
      ) : data ? (
        <>
          <div className="bg-soma-band px-4 py-2">
            <Facts
              label="Totals"
              items={[
                ['Active clinics', `${data.kpis.active_clinics} of ${data.kpis.total_clinics}`],
                ['Monthly revenue', formatInrPaise(data.kpis.mrr_paise)],
                ['Requests waiting', data.kpis.pending_requests],
                ...(data.kpis.open_support !== undefined
                  ? [['Support & enquiries waiting', data.kpis.open_support] as [string, number]]
                  : []),
                [
                  'AI and WhatsApp cost this month',
                  `${formatInrPaise(data.kpis.monthly_cogs_paise)} of ${formatInrPaise(data.kpis.cogs_guardrail_paise)} limit`,
                ],
                ['Clinics using voice', data.kpis.scribe_live_clinics],
                ['Voice tests recorded', data.kpis.eval_runs_count],
              ]}
            />
          </div>

          {data.clinics_to_open && data.clinics_to_open.length > 0 && (
            <section aria-label="Clinics not open yet" className="flex flex-col gap-1">
              <Heading>Clinics not open yet</Heading>
              <Rows
                label="Clinics not open yet"
                items={data.clinics_to_open}
                itemKey={(x) => x.clinic_id}
              >
                {(clinic) => (
                  <>
                    <WordAction
                      className="mr-auto"
                      onClick={() => onNavigate(`/clinics/${clinic.clinic_id}`)}
                    >
                      {clinic.clinic_name}
                    </WordAction>
                    {clinic.waiting_for === 'price' ? (
                      <span className="text-soma-amber">
                        Set its price and ask its owner to agree, under Deal and billing.
                      </span>
                    ) : (
                      <span className="text-soma-muted">
                        {clinic.waiting_for === 'payment'
                          ? 'Its owner has agreed. Waiting for the first payment.'
                          : 'Waiting for its owner to agree.'}
                      </span>
                    )}
                  </>
                )}
              </Rows>
            </section>
          )}

          {data.dues && data.dues.length > 0 && (
            <section aria-label="Payments due" className="flex flex-col gap-1">
              <Heading
                action={<WordAction onClick={() => onNavigate('/payments')}>Payments</WordAction>}
              >
                Unpaid and due soon
              </Heading>
              <Rows label="Unpaid and due soon" items={data.dues} itemKey={(d) => d.clinic_id}>
                {(due) => (
                  <>
                    <WordAction
                      className="mr-auto"
                      onClick={() => onNavigate(`/payments/${due.clinic_id}`)}
                    >
                      {due.clinic_name}
                    </WordAction>
                    <span className="text-soma-amber">
                      {due.overdue_since &&
                        `${rupees(due.overdue_paise)} overdue since ${dayWords(due.overdue_since)}. `}
                      {due.due_soon &&
                        due.next_due_on &&
                        `${rupees(due.next_due_paise)} due on ${dayWords(due.next_due_on)}.`}
                    </span>
                  </>
                )}
              </Rows>
            </section>
          )}

          <section className="flex flex-col gap-1">
            <Heading
              action={<WordAction onClick={() => onNavigate('/requests')}>All requests</WordAction>}
            >
              Feature requests
            </Heading>
            {data.pending_requests.length === 0 ? (
              <p className="text-soma-muted">No requests waiting.</p>
            ) : (
              <Rows label="Feature requests" items={data.pending_requests} itemKey={(r) => r.id}>
                {(req) => (
                  <>
                    <span className="mr-auto">
                      <strong className="font-semibold">
                        {req.clinic_name}: {req.dock_id}
                      </strong>{' '}
                      <span className="text-soma-muted">{req.note}</span>
                    </span>
                    <WordAction
                      busy={busyId === req.id}
                      busyLabel="Approving"
                      onClick={() => void quickApprove(req.id)}
                    >
                      Approve, included
                    </WordAction>
                  </>
                )}
              </Rows>
            )}
          </section>

          <section className="flex flex-col gap-1">
            <Heading
              action={<WordAction onClick={() => onNavigate('/clinics')}>Clinics</WordAction>}
            >
              Near their monthly limit
            </Heading>
            {data.quota_alerts.length === 0 ? (
              <p className="text-soma-muted">Every clinic is below 80% of its limits.</p>
            ) : (
              <Rows
                label="Near their monthly limit"
                items={data.quota_alerts}
                itemKey={(a) => `${a.clinic_id}:${a.dock_id}:${a.meter_key}`}
              >
                {(al) => (
                  <>
                    <WordAction
                      className="mr-auto"
                      onClick={() => onNavigate(`/clinics/${al.clinic_id}`)}
                    >
                      {al.clinic_name}
                    </WordAction>
                    <span className="text-soma-amber">
                      {al.dock_id}: {al.used} of {al.limit} used ({al.percent}%)
                    </span>
                  </>
                )}
              </Rows>
            )}
          </section>
        </>
      ) : null}
    </SomaPage>
  );
}

function Rows<T>({
  label,
  items,
  itemKey,
  children,
}: {
  label: string;
  items: readonly T[];
  itemKey: (item: T) => string;
  children: (item: T) => ReactNode;
}) {
  return (
    <LongList
      label={label}
      items={items}
      itemKey={itemKey}
      renderItem={(item) => (
        <div className="flex w-full flex-wrap items-center justify-between gap-x-4">
          {children(item)}
        </div>
      )}
    />
  );
}
