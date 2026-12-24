import { useEffect, useState } from 'react';
import { Choice, cn, Field, FilledButton, LongList, SkeletonRows, WordAction } from '@clinic-os/ui';
import { Problem, Saved } from '../components/bits';
import { SomaPage } from '../components/SomaPage';
import { useAdminLevel } from '../lib/admin-level';
import { toPaise } from './payments/words';
import {
  formatInrPaise,
  listAdminRequests,
  resolveAdminRequest,
  type AdminDockRequestItem,
} from '../lib/admin-api';

export interface RequestsInboxPageProps {
  initialRequests?: AdminDockRequestItem[];
  onResolved?: () => void;
}

const PERIOD = { monthly: 'month', quarterly: 'quarter', yearly: 'year' } as const;

type StatusTab = 'open' | 'approved' | 'declined' | 'all';

export function RequestsInboxPage({ initialRequests, onResolved }: RequestsInboxPageProps) {
  const canApprove = useAdminLevel() === 'super_admin';
  const [requests, setRequests] = useState<AdminDockRequestItem[]>(initialRequests ?? []);
  const [statusTab, setStatusTab] = useState<StatusTab>('open');
  const [selectedId, setSelectedId] = useState<string | null>(initialRequests?.[0]?.id ?? null);
  const [loading, setLoading] = useState(!initialRequests);
  const [busy, setBusy] = useState(false);
  const [price, setPrice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const res = await listAdminRequests('all');
      setRequests(res.requests);
      if (!selectedId && res.requests.length > 0) {
        setSelectedId(res.requests[0]?.id ?? null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dock requests');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialRequests) void refresh();
  }, [initialRequests]);

  const counts = {
    open: requests.filter((r) => r.status === 'open').length,
    approved: requests.filter((r) => r.status === 'approved').length,
    declined: requests.filter((r) => r.status === 'declined').length,
    all: requests.length,
  };

  const visible = statusTab === 'all' ? requests : requests.filter((r) => r.status === statusTab);
  const selected = visible.find((r) => r.id === selectedId) ?? visible[0] ?? null;

  // A price typed for one request must never be sent with another.
  useEffect(() => setPrice(''), [selected?.id]);

  async function decide(
    requestId: string,
    decision: 'approve_included' | 'grant_trial' | 'approve_paid' | 'decline',
  ) {
    const period = selected?.billing_period;
    let paid = {};
    if (decision === 'approve_paid') {
      const paise = toPaise(price);
      if (paise === null || !period) {
        setError(
          period
            ? 'Enter the agreed add-on price in rupees.'
            : 'This clinic has no deal yet. Save one on its page first.',
        );
        return;
      }
      paid = { addon_price_paise: paise, billing_period: period };
    }
    setBusy(true);
    setError(null);
    try {
      await resolveAdminRequest(requestId, { decision, trial_days: 14, ...paid });
      setToast(
        decision === 'decline' ? 'Request declined' : 'Switched on for the clinic',
      );
      await refresh();
      onResolved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve request');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SomaPage title="Requests">
      <Saved text={toast} onClose={() => setToast(null)} />
      <Problem text={error} onRetry={() => void refresh()} />
      <Choice
        label="Show"
        value={statusTab}
        onChange={setStatusTab}
        options={[
          { value: 'open', label: `New (${counts.open})` },
          { value: 'approved', label: `Approved (${counts.approved})` },
          { value: 'declined', label: `Declined (${counts.declined})` },
          { value: 'all', label: 'All' },
        ]}
      />

      {loading ? (
        <SkeletonRows label="Loading the requests" rows={4} />
      ) : !selected ? (
        <p className="text-soma-muted">No requests here.</p>
      ) : (
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
          <section aria-label="Requests list" className="bg-soma-wash p-2 lg:w-80 lg:shrink-0">
            <LongList
              label="Feature requests"
              items={visible}
              itemKey={(r) => r.id}
              renderItem={(req) => (
                <button
                  type="button"
                  aria-current={selected.id === req.id ? 'true' : undefined}
                  onClick={() => setSelectedId(req.id)}
                  className={cn(
                    'w-full py-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-soma-pen',
                    selected.id === req.id && 'font-bold text-soma-pen',
                  )}
                >
                  {req.clinic_name}: {req.dock_name}
                </button>
              )}
            />
          </section>

          <section aria-label="Request" className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="bg-soma-band px-4 py-3">
              <h2 className="text-soma-h2 font-semibold">{`${selected.dock_name} Request`}</h2>
              <p className="tabular-nums">
                {selected.clinic_name}, {selected.plan_name} (
                {formatInrPaise(selected.monthly_price_paise)}/mo).{' '}
                <strong className="font-semibold">
                  {selected.status === 'open'
                    ? 'New'
                    : selected.status === 'approved'
                      ? 'Approved'
                      : 'Declined'}
                </strong>
              </p>
            </div>
            <div>
              <p className="text-soma-sm text-soma-muted">Note from the clinic</p>
              <p>{selected.note || 'No note.'}</p>
            </div>

            {selected.status === 'open' && (
              <div className="flex flex-wrap items-end gap-6">
                {canApprove && (
                  <>
                    <FilledButton
                      disabled={busy}
                      onClick={() => void decide(selected.id, 'approve_included')}
                    >
                      Approve Included
                    </FilledButton>
                    <WordAction
                      disabled={busy}
                      onClick={() => void decide(selected.id, 'grant_trial')}
                    >
                      Grant 14-Day Trial
                    </WordAction>
                    <Field
                      label={`Agreed add-on price a ${PERIOD[selected.billing_period ?? 'monthly']}, ₹`}
                      inputMode="decimal"
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                    />
                    <WordAction
                      disabled={busy}
                      onClick={() => void decide(selected.id, 'approve_paid')}
                    >
                      Approve as Paid Add-on
                    </WordAction>
                  </>
                )}
                <WordAction disabled={busy} onClick={() => void decide(selected.id, 'decline')}>
                  Decline
                </WordAction>
              </div>
            )}
          </section>
        </div>
      )}
    </SomaPage>
  );
}
