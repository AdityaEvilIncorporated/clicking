import { useEffect, useState } from 'react';
import { ClinicalToast, TableSkeleton, cn } from '@clinic-os/ui';
import { CheckCircle2 } from 'lucide-react';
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
        decision === 'decline' ? 'Request declined' : 'Dock enabled live for clinic via SSE',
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
    <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-screen">
      <ClinicalToast
        visible={Boolean(toast)}
        message={toast ?? ''}
        position="fixed"
        onDismiss={() => setToast(null)}
      />

      {/* Left List */}
      <section className="lg:col-span-5 bg-light-surface border-r border-light-outline-variant flex flex-col">
        <div className="p-gutter-md border-b border-light-outline-variant flex flex-wrap items-center gap-gutter-xs">
          {(
            [
              { key: 'open', label: `New (${counts.open})` },
              { key: 'approved', label: `Approved (${counts.approved})` },
              { key: 'declined', label: `Declined (${counts.declined})` },
              { key: 'all', label: 'All' },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setStatusTab(t.key)}
              className={cn(
                'px-gutter-sm py-gutter-xs rounded font-label text-label-sm transition-colors duration-state-change',
                statusTab === t.key
                  ? 'bg-light-primary-container text-light-on-primary-container'
                  : 'text-light-on-surface-variant hover:bg-light-surface-container',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="p-gutter-md">
            <TableSkeleton rows={4} />
          </div>
        ) : visible.length === 0 ? (
          <div className="p-gutter-xl flex flex-col items-center gap-gutter-xs text-center">
            <CheckCircle2 className="w-6 h-6 text-safety-green" aria-hidden="true" />
            <p className="font-label text-label-sm text-light-on-surface">No requests here</p>
            <p className="font-body text-body-sm text-light-on-surface-variant">
              Nothing in this status queue.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-light-outline-variant">
            {visible.map((req) => {
              const active = selected?.id === req.id;
              return (
                <button
                  key={req.id}
                  type="button"
                  onClick={() => setSelectedId(req.id)}
                  className={cn(
                    'w-full text-left p-gutter-lg transition-colors duration-state-change',
                    active
                      ? 'bg-light-primary-container/25'
                      : 'hover:bg-light-surface-container-low',
                  )}
                >
                  <div className="flex items-center justify-between gap-gutter-sm">
                    <p className="font-label text-label-lg text-light-on-surface">
                      {req.clinic_name} · {req.dock_name}
                    </p>
                    <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
                      {req.dock_tier}
                    </span>
                  </div>
                  <p className="font-body text-body-sm text-light-on-surface-variant mt-gutter-xs">
                    {req.note || 'Requested from clinic Docks & Plan'}
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Right Detail & 1-Click Decisions */}
      <section className="lg:col-span-7 p-gutter-xl flex flex-col gap-gutter-xl">
        {error && (
          <div
            role="alert"
            className="px-gutter-md py-gutter-sm rounded-lg bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
          >
            {error}
          </div>
        )}

        {selected ? (
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-col gap-gutter-lg shadow-card">
            <div className="flex items-start justify-between gap-gutter-md">
              <div>
                <h1 className="font-headline text-headline-md text-light-on-surface">
                  {`${selected.dock_name} Request`}
                </h1>
                <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                  {selected.clinic_name} · {selected.plan_name} (
                  {formatInrPaise(selected.monthly_price_paise)}/mo)
                </p>
              </div>
              <span
                className={cn(
                  'px-gutter-sm py-gutter-xs rounded-full font-label text-label-sm',
                  selected.status === 'open'
                    ? 'bg-safety-amber-bg text-on-safety-amber-bg'
                    : selected.status === 'approved'
                      ? 'bg-safety-green-bg text-on-safety-green-bg'
                      : 'bg-safety-red-bg text-on-safety-red-bg',
                )}
              >
                {selected.status === 'open'
                  ? 'New'
                  : selected.status === 'approved'
                    ? 'Approved'
                    : 'Declined'}
              </span>
            </div>

            <div className="p-gutter-md rounded-lg bg-light-surface-container-low border border-light-outline-variant">
              <p className="font-label text-label-sm text-light-on-surface-variant mb-gutter-xs">
                Doctor Note
              </p>
              <p className="font-body text-body-md text-light-on-surface">
                {selected.note || 'No custom note attached.'}
              </p>
            </div>

            {selected.status === 'open' && (
              <div className="flex flex-wrap items-center gap-gutter-sm pt-gutter-sm">
                {canApprove && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void decide(selected.id, 'approve_included')}
                      className="min-h-[44px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-lg disabled:opacity-60"
                    >
                      Approve Included
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void decide(selected.id, 'grant_trial')}
                      className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container disabled:opacity-60"
                    >
                      Grant 14-Day Trial
                    </button>
                    <label className="flex flex-col gap-gutter-xs font-label text-label-sm text-light-on-surface-variant">
                      Agreed add-on price a {PERIOD[selected.billing_period ?? 'monthly']}, ₹
                      <input
                        inputMode="decimal"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                        className="min-h-[44px] w-40 px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-md text-light-on-surface"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void decide(selected.id, 'approve_paid')}
                      className="min-h-[44px] px-gutter-md rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container disabled:opacity-60"
                    >
                      Approve as Paid Add-on
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void decide(selected.id, 'decline')}
                  className="min-h-[44px] px-gutter-md rounded-lg text-safety-red font-label text-label-sm hover:bg-safety-red-bg disabled:opacity-60"
                >
                  Decline
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant">
            Select a dock request from the left queue to inspect and resolve it.
          </div>
        )}
      </section>
    </div>
  );
}
