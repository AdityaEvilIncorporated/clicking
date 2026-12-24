import { useEffect, useState } from 'react';
import { AdminKpiSkeleton } from '@clinic-os/ui';
import { AlertTriangle, CheckCircle2, Plus } from 'lucide-react';
import {
  formatInrPaise,
  getAdminOverview,
  resolveAdminRequest,
  type AdminOverviewResponse,
} from '../lib/admin-api';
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
      const res = await getAdminOverview();
      setData(res);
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

  const cogsRatio = data
    ? Math.min(
        100,
        Math.round((data.kpis.monthly_cogs_paise / data.kpis.cogs_guardrail_paise) * 100),
      )
    : 0;

  return (
    <div className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full flex flex-col gap-gutter-xl">
      <header className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div>
          <h1 className="font-headline text-headline-lg text-light-on-surface">
            Executive Command Overview
          </h1>
          <p className="font-body text-body-sm text-light-on-surface-variant">
            Live platform telemetry · ap-south-1
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenOnboard}
          className="min-h-[40px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm inline-flex items-center gap-gutter-xs transition-colors duration-state-change"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Onboard Clinic</span>
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="px-gutter-md py-gutter-sm rounded-lg bg-safety-red-bg text-on-safety-red-bg font-label text-label-sm"
        >
          {error}
        </div>
      )}

      {loading && !data ? (
        <AdminKpiSkeleton cards={5} />
      ) : data ? (
        <>
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-gutter-md tabular-nums">
            <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-xs shadow-card">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Active Clinics
              </span>
              <span className="font-headline text-headline-lg text-light-on-surface">
                {data.kpis.active_clinics}
              </span>
              <span className="font-body text-body-sm text-light-on-surface-variant">
                {data.kpis.total_clinics} total onboarded
              </span>
            </div>

            <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-xs shadow-card">
              <span className="font-label text-label-sm text-light-on-surface-variant">MRR</span>
              <span className="font-headline text-headline-lg text-light-on-surface">
                {formatInrPaise(data.kpis.mrr_paise)}
              </span>
              <span className="font-body text-body-sm text-safety-green">Active plans</span>
            </div>

            <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-xs shadow-card">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Pending Requests
              </span>
              <span className="font-headline text-headline-lg text-light-on-surface">
                {data.kpis.pending_requests}
              </span>
              <button
                type="button"
                onClick={() => onNavigate('/requests')}
                className="text-left font-label text-label-sm text-clinical-teal hover:text-clinical-teal-hover"
              >
                Open inbox →
              </button>
            </div>

            <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-xs shadow-card">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                AI + WA COGS
              </span>
              <span className="font-headline text-headline-lg text-light-on-surface">
                {formatInrPaise(data.kpis.monthly_cogs_paise)}
              </span>
              <div className="flex flex-col gap-1">
                <div className="h-1.5 rounded-full bg-light-surface-container overflow-hidden">
                  <div
                    className="h-full bg-clinical-teal rounded-full"
                    style={{ width: `${cogsRatio}%` }}
                  />
                </div>
                <span className="font-mono text-mono-sm text-light-on-surface-variant">
                  vs {formatInrPaise(data.kpis.cogs_guardrail_paise)} guardrail
                </span>
              </div>
            </div>

            <div className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-xs shadow-card">
              <span className="font-label text-label-sm text-light-on-surface-variant">
                Scribe Live
              </span>
              <span className="font-headline text-headline-lg text-light-on-surface">
                {data.kpis.scribe_live_clinics}
              </span>
              <span className="font-body text-body-sm text-light-on-surface-variant">
                {data.kpis.eval_runs_count} eval runs recorded
              </span>
            </div>
          </section>

          {data.dues && data.dues.length > 0 && (
            <section
              aria-label="Payments due"
              className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-sm tabular-nums shadow-card"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-title text-title-md text-light-on-surface">
                  Unpaid and due soon
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('/payments')}
                  className="font-label text-label-sm text-clinical-teal hover:text-clinical-teal-hover"
                >
                  Payments →
                </button>
              </div>
              <ul className="divide-y divide-light-outline-variant">
                {data.dues.map((due) => (
                  <li key={due.clinic_id}>
                    <button
                      type="button"
                      onClick={() => onNavigate(`/payments/${due.clinic_id}`)}
                      className="w-full min-h-[44px] py-gutter-sm text-left flex flex-wrap justify-between gap-gutter-sm"
                    >
                      <span className="font-label text-label-lg text-light-on-surface">
                        {due.clinic_name}
                      </span>
                      <span className="font-body text-body-sm text-light-on-surface-variant">
                        {due.overdue_since &&
                          `${rupees(due.overdue_paise)} overdue since ${dayWords(due.overdue_since)}. `}
                        {due.due_soon &&
                          due.next_due_on &&
                          `${rupees(due.next_due_paise)} due on ${dayWords(due.next_due_on)}.`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="grid grid-cols-1 lg:grid-cols-12 gap-gutter-xl">
            <div className="lg:col-span-7 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-md shadow-card">
              <div className="flex items-center justify-between">
                <h2 className="font-title text-title-md text-light-on-surface">
                  Pending Feature Requests
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('/requests')}
                  className="font-label text-label-sm text-clinical-teal hover:text-clinical-teal-hover"
                >
                  View all →
                </button>
              </div>

              {data.pending_requests.length === 0 ? (
                <div className="py-gutter-xl flex flex-col items-center gap-gutter-xs text-center">
                  <CheckCircle2 className="w-6 h-6 text-safety-green" aria-hidden="true" />
                  <p className="font-label text-label-sm text-light-on-surface">Inbox clear</p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    No open dock requests awaiting approval.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-light-outline-variant">
                  {data.pending_requests.map((req) => (
                    <div
                      key={req.id}
                      className="py-gutter-md flex flex-wrap items-center justify-between gap-gutter-sm"
                    >
                      <div>
                        <p className="font-label text-label-lg text-light-on-surface">
                          {req.clinic_name} · {req.dock_id}
                        </p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {req.note || 'Requested from clinic Docks & Plan page'}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={busyId === req.id}
                        onClick={() => void quickApprove(req.id)}
                        className="min-h-[36px] px-gutter-md rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm transition-colors duration-state-change disabled:opacity-60"
                      >
                        {busyId === req.id ? 'Approving…' : 'Approve Included'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-5 bg-light-surface border border-light-outline-variant rounded-xl p-gutter-lg flex flex-col gap-gutter-md shadow-card">
              <div className="flex items-center justify-between">
                <h2 className="font-title text-title-md text-light-on-surface">Quota Alerts</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('/clinics')}
                  className="font-label text-label-sm text-clinical-teal hover:text-clinical-teal-hover"
                >
                  Clinics →
                </button>
              </div>

              {data.quota_alerts.length === 0 ? (
                <div className="py-gutter-xl flex flex-col items-center gap-gutter-xs text-center">
                  <CheckCircle2 className="w-6 h-6 text-safety-green" aria-hidden="true" />
                  <p className="font-label text-label-sm text-light-on-surface">
                    All clinics within monthly quota
                  </p>
                  <p className="font-body text-body-sm text-light-on-surface-variant">
                    No meter has crossed the 80% warning threshold.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-gutter-sm tabular-nums">
                  {data.quota_alerts.map((al) => (
                    <button
                      key={`${al.clinic_id}:${al.dock_id}:${al.meter_key}`}
                      type="button"
                      onClick={() => onNavigate(`/clinics/${al.clinic_id}`)}
                      className="text-left p-gutter-md rounded-lg border border-light-outline-variant bg-light-surface-container-low hover:bg-light-surface-container flex items-center justify-between gap-gutter-sm"
                    >
                      <div className="flex items-center gap-gutter-sm">
                        <AlertTriangle
                          className="w-4 h-4 text-safety-amber shrink-0"
                          aria-hidden="true"
                        />
                        <div>
                          <p className="font-label text-label-sm text-light-on-surface">
                            {al.clinic_name}
                          </p>
                          <p className="font-body text-body-sm text-light-on-surface-variant">
                            {al.dock_id} · {al.used} / {al.limit}
                          </p>
                        </div>
                      </div>
                      <span className="px-gutter-sm py-0.5 rounded-full bg-safety-amber-bg text-on-safety-amber-bg font-mono text-mono-sm">
                        {al.percent}%
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
