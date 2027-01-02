import { useEffect, useRef, useState } from 'react';
import { Choice, Field, FilledButton, SkeletonRows, Table } from '@clinic-os/ui';
import {
  formatInrPaise,
  getAdminCatalog,
  listAdminClinics,
  type AdminClinicListItem,
  type AdminPlan,
} from '../../lib/admin-api';
import { Problem } from '../../components/bits';
import { SomaPage } from '../../components/SomaPage';
import { useAdminLevel } from '../../lib/admin-level';
import { OnboardDrawer } from './OnboardDrawer';

export interface ClinicsDirectoryPageProps {
  initialClinics?: AdminClinicListItem[];
  plans?: AdminPlan[];
  initialOnboardOpen?: boolean;
  onNavigate: (path: string) => void;
}

type StatusFilter = 'all' | 'active' | 'trialing' | 'past_due' | 'paused' | 'cancelled';

const EMPTY_PLANS: AdminPlan[] = [];

const STATUS_WORDS: Record<string, string> = {
  active: 'Active',
  trialing: 'Trial',
  past_due: 'Past due',
  paused: 'Paused',
  cancelled: 'Cancelled',
};

export function ClinicsDirectoryPage({
  initialClinics,
  plans = EMPTY_PLANS,
  initialOnboardOpen = false,
  onNavigate,
}: ClinicsDirectoryPageProps) {
  const canChange = useAdminLevel() === 'super_admin';
  const [clinics, setClinics] = useState<AdminClinicListItem[]>(initialClinics ?? []);
  const [loadedPlans, setLoadedPlans] = useState<AdminPlan[]>(plans);
  const fetchedCatalogRef = useRef(false);
  const [loading, setLoading] = useState(!initialClinics);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [drawerOpen, setDrawerOpen] = useState(initialOnboardOpen);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const res = await listAdminClinics();
      setClinics(res.clinics);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load clinics');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!initialClinics) void refresh();
  }, [initialClinics]);

  useEffect(() => {
    if (plans.length > 0) {
      setLoadedPlans(plans);
      return;
    }
    if (!canChange || fetchedCatalogRef.current) return;
    let active = true;
    void getAdminCatalog()
      .then((res) => {
        if (!active) return;
        fetchedCatalogRef.current = true;
        if (res.plans.length > 0) setLoadedPlans(res.plans.filter((p) => p.active));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [canChange, plans]);

  useEffect(() => {
    setDrawerOpen(initialOnboardOpen);
  }, [initialOnboardOpen]);

  const filtered = clinics.filter((c) => {
    const q = query.trim().toLowerCase();
    const hay = `${c.name} ${c.city ?? ''} ${c.slug}`.toLowerCase();
    const matchesQ = !q || hay.includes(q);
    const matchesStatus = statusFilter === 'all' || c.subscription_status === statusFilter;
    return matchesQ && matchesStatus;
  });

  const totalMrrPaise = clinics.reduce(
    (sum, c) => sum + (c.subscription_status === 'active' ? c.monthly_price_paise : 0),
    0,
  );

  return (
    <SomaPage
      title="Clinics"
      intro={`${clinics.length} clinics${canChange ? `, ${formatInrPaise(totalMrrPaise)} a month` : ''}`}
      action={
        canChange && <FilledButton onClick={() => setDrawerOpen(true)}>Add clinic</FilledButton>
      }
    >
      <Problem text={error} onRetry={() => void refresh()} />

      <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
        <Field
          label="Search clinic or city"
          type="search"
          className="w-full max-w-sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Choice
          label="Filter by status"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'active', label: 'Active' },
            { value: 'trialing', label: 'Trial' },
            { value: 'past_due', label: 'Past due' },
            { value: 'paused', label: 'Paused' },
            { value: 'cancelled', label: 'Cancelled' },
          ]}
        />
      </div>

      {loading ? (
        <SkeletonRows label="Loading the clinics" rows={6} />
      ) : filtered.length === 0 ? (
        <p className="text-soma-muted">No clinics match.</p>
      ) : (
        <Table
          caption="Clinics"
          minWidth={760}
          rows={filtered}
          rowKey={(cl) => cl.id}
          columns={[
            {
              id: 'clinic',
              header: 'Clinic',
              cell: (cl) => (
                <>
                  <a
                    href={`/clinics/${cl.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate(`/clinics/${cl.id}`);
                    }}
                    className="inline-block py-2 font-semibold text-soma-pen underline-offset-4 hover:underline"
                  >
                    {cl.name}
                  </a>
                  <span className="block text-soma-sm text-soma-muted">
                    {cl.city ?? 'India'}, {cl.staff_count}{' '}
                    {cl.staff_count === 1 ? 'person' : 'people'}
                  </span>
                </>
              ),
            },
            {
              id: 'deal',
              header: 'Deal',
              cell: (cl) => `${cl.plan_name}, ${formatInrPaise(cl.monthly_price_paise)}/mo`,
            },
            {
              id: 'features',
              header: 'Features on',
              numeric: true,
              cell: (cl) => cl.active_docks_count,
            },
            {
              id: 'consults',
              header: 'Voice visits this month',
              numeric: true,
              cell: (cl) => cl.month_consults,
            },
            {
              id: 'voice',
              header: 'Voice',
              cell: (cl) =>
                cl.scribe_live
                  ? 'On'
                  : cl.latest_eval?.passes_gate
                    ? 'Test passed, off'
                    : 'Not tested yet',
            },
            {
              id: 'status',
              header: 'Status',
              cell: (cl) => (
                <span
                  className={
                    cl.waiting_for === 'price' || cl.subscription_status === 'past_due'
                      ? 'text-soma-amber'
                      : cl.subscription_status === 'paused' ||
                          cl.subscription_status === 'cancelled'
                        ? 'text-soma-danger'
                        : ''
                  }
                >
                  {cl.waiting_for === 'price'
                    ? 'Closed, set its price'
                    : cl.waiting_for === 'agreement'
                      ? 'Closed until its owner agrees'
                      : cl.waiting_for === 'payment'
                        ? 'Closed until its first payment'
                        : (STATUS_WORDS[cl.subscription_status] ?? 'No plan')}
                </span>
              ),
            },
          ]}
        />
      )}

      <OnboardDrawer
        open={drawerOpen}
        plans={loadedPlans}
        onClose={() => setDrawerOpen(false)}
        onNavigate={onNavigate}
      />
    </SomaPage>
  );
}
