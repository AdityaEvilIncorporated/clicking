import { useEffect, useState, type FormEvent } from 'react';
import {
  DockToggleSwitch,
  LiveSidebarPreview,
  TableSkeleton,
  cn,
  type SidebarPreviewItem,
} from '@clinic-os/ui';
import { Plus, Search, X } from 'lucide-react';
import {
  formatInrPaise,
  listAdminClinics,
  onboardAdminClinic,
  type AdminClinicListItem,
  type AdminPlan,
} from '../lib/admin-api';

export interface ClinicsDirectoryPageProps {
  initialClinics?: AdminClinicListItem[];
  plans?: AdminPlan[];
  initialOnboardOpen?: boolean;
  onNavigate: (path: string) => void;
}

const STARTING_DOCK_OPTIONS = [
  { id: 'ambient-scribe', label: 'Ambient AI Scribe', description: 'Voice → structured RxDraft' },
  { id: 'reception-queue', label: 'Reception Queue', description: 'Walk-in & token desk' },
  { id: 'mini-pharmacy', label: 'Mini Pharmacy', description: 'FEFO & H1 log' },
  { id: 'fee-tally', label: 'Fee Tally', description: 'Cash & UPI day close' },
] as const;

type StatusFilter = 'all' | 'active' | 'trialing' | 'past_due';

function statusBadge(status: AdminClinicListItem['subscription_status']) {
  if (status === 'active') {
    return { label: 'Active', cls: 'bg-safety-green-bg text-on-safety-green-bg' };
  }
  if (status === 'trialing') {
    return { label: 'Trial', cls: 'bg-safety-amber-bg text-on-safety-amber-bg' };
  }
  if (status === 'past_due') {
    return { label: 'Past Due', cls: 'bg-safety-red-bg text-on-safety-red-bg' };
  }
  return { label: 'None', cls: 'bg-light-surface-container text-light-on-surface-variant' };
}

export function ClinicsDirectoryPage({
  initialClinics,
  plans = [],
  initialOnboardOpen = false,
  onNavigate,
}: ClinicsDirectoryPageProps) {
  const [clinics, setClinics] = useState<AdminClinicListItem[]>(initialClinics ?? []);
  const [loading, setLoading] = useState(!initialClinics);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [drawerOpen, setDrawerOpen] = useState(initialOnboardOpen);

  // Onboard drawer state
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [dataRegion, setDataRegion] = useState<'ap-mumbai-1' | 'ap-hyderabad-1'>('ap-mumbai-1');
  const [planId, setPlanId] = useState(plans[0]?.id ?? '');
  const [selectedDocks, setSelectedDocks] = useState<Record<string, boolean>>({
    'ambient-scribe': true,
    'reception-queue': true,
    'mini-pharmacy': false,
    'fee-tally': true,
  });
  const [submitting, setSubmitting] = useState(false);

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

  const previewItems: SidebarPreviewItem[] = [
    {
      id: 'consult',
      label: 'Consult',
      enabled: Boolean(selectedDocks['ambient-scribe']),
      active: true,
    },
    {
      id: 'reception-queue',
      label: 'Front Desk',
      enabled: Boolean(selectedDocks['reception-queue']),
    },
    {
      id: 'mini-pharmacy',
      label: 'Mini Pharmacy',
      enabled: Boolean(selectedDocks['mini-pharmacy']),
    },
    {
      id: 'fee-tally',
      label: 'Billing',
      enabled: Boolean(selectedDocks['fee-tally']),
    },
    { id: 'patients', label: 'Patients', enabled: true, core: true },
    { id: 'settings', label: 'Settings', enabled: true, core: true },
  ];

  async function handleOnboard(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !ownerEmail.trim()) {
      setError('Clinic name and owner email are required');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const startingDocks = Object.entries(selectedDocks)
        .filter(([, on]) => on)
        .map(([id]) => id);
      const created = await onboardAdminClinic({
        name: name.trim(),
        city: city.trim() || null,
        data_region: dataRegion,
        owner_email: ownerEmail.trim().toLowerCase(),
        ...(planId ? { plan_id: planId } : {}),
        starting_docks: startingDocks,
      });
      setDrawerOpen(false);
      setName('');
      setCity('');
      setOwnerEmail('');
      onNavigate(`/clinics/${created.clinic.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to onboard clinic');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex-1 p-gutter-xl max-w-6xl mx-auto w-full flex flex-col gap-gutter-lg">
      <header className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div className="flex flex-col gap-gutter-xs">
          <h1 className="font-headline text-headline-lg text-light-on-surface">
            Clinics Directory
          </h1>
          <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
            {clinics.length} clinics · {formatInrPaise(totalMrrPaise)} MRR
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="min-h-[40px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm inline-flex items-center gap-gutter-xs transition-colors duration-state-change"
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

      <section className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div className="relative flex-1 min-w-[240px] max-w-sm">
          <Search
            className="w-4 h-4 text-light-on-surface-variant absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search clinic or city..."
            aria-label="Search clinic or city"
            className="w-full min-h-[40px] pl-10 pr-gutter-md rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface focus:border-clinical-teal focus:ring-clinical-teal"
          />
        </div>

        <div
          className="flex flex-wrap items-center gap-gutter-xs"
          role="group"
          aria-label="Filter by status"
        >
          {(
            [
              { key: 'all', label: 'All' },
              { key: 'active', label: 'Active' },
              { key: 'trialing', label: 'Trial' },
              { key: 'past_due', label: 'Past Due' },
            ] as const
          ).map((pill) => {
            const active = statusFilter === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => setStatusFilter(pill.key)}
                className={cn(
                  'min-h-[36px] px-gutter-md rounded-full font-label text-label-sm transition-colors duration-state-change',
                  active
                    ? 'bg-obsidian text-dark-on-surface'
                    : 'bg-light-surface border border-light-outline-variant text-light-on-surface-variant hover:bg-light-surface-container',
                )}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </section>

      {loading ? (
        <TableSkeleton
          rows={5}
          columns={[
            { label: 'Clinic & City', widthClass: 'flex-1' },
            { label: 'Plan', widthClass: 'w-32' },
            { label: 'Active Docks', widthClass: 'w-24' },
            { label: 'Scribe', widthClass: 'w-24' },
            { label: 'Status', widthClass: 'w-24' },
            { label: 'Action', widthClass: 'w-20', align: 'right' },
          ]}
        />
      ) : (
        <section className="bg-light-surface border border-light-outline-variant rounded-xl overflow-hidden shadow-card">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-light-outline-variant bg-light-surface-container-low">
                  <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant">
                    Clinic &amp; City
                  </th>
                  <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                    Plan &amp; ₹/mo
                  </th>
                  <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                    Active Docks
                  </th>
                  <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant text-right">
                    Month Consults
                  </th>
                  <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                    Scribe Gate
                  </th>
                  <th className="py-gutter-md px-gutter-md font-label text-label-sm text-light-on-surface-variant">
                    Status
                  </th>
                  <th className="py-gutter-md px-gutter-lg font-label text-label-sm text-light-on-surface-variant text-right">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant tabular-nums">
                {filtered.map((cl) => {
                  const badge = statusBadge(cl.subscription_status);
                  return (
                    <tr key={cl.id} className="hover:bg-light-surface-container-low">
                      <td className="py-gutter-md px-gutter-lg">
                        <p className="font-label text-label-lg text-light-on-surface">{cl.name}</p>
                        <p className="font-body text-body-sm text-light-on-surface-variant">
                          {cl.city ?? 'India'} · {cl.doctor_count} Doctors
                        </p>
                      </td>
                      <td className="py-gutter-md px-gutter-md font-body text-body-sm text-light-on-surface">
                        {cl.plan_name} · {formatInrPaise(cl.monthly_price_paise)}/mo
                      </td>
                      <td className="py-gutter-md px-gutter-md">
                        <span className="px-gutter-sm py-0.5 rounded-full bg-light-surface-container text-light-on-surface-variant font-mono text-mono-sm">
                          {cl.active_docks_count} active
                        </span>
                      </td>
                      <td className="py-gutter-md px-gutter-md font-mono text-mono-sm text-light-on-surface text-right">
                        {cl.month_consults}
                      </td>
                      <td className="py-gutter-md px-gutter-md">
                        <span
                          className={cn(
                            'px-gutter-sm py-0.5 rounded-full font-label text-label-sm',
                            cl.scribe_live
                              ? 'bg-safety-green-bg text-on-safety-green-bg'
                              : cl.latest_eval?.passes_gate
                                ? 'bg-light-primary-container text-light-on-primary-container'
                                : 'bg-light-surface-container text-light-on-surface-variant',
                          )}
                        >
                          {cl.scribe_live
                            ? 'Live'
                            : cl.latest_eval?.passes_gate
                              ? 'Gate Passed'
                              : 'Gated'}
                        </span>
                      </td>
                      <td className="py-gutter-md px-gutter-md">
                        <span
                          className={cn(
                            'px-gutter-sm py-0.5 rounded-full font-label text-label-sm',
                            badge.cls,
                          )}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-gutter-md px-gutter-lg text-right">
                        <a
                          href={`/clinics/${cl.id}`}
                          onClick={(e) => {
                            e.preventDefault();
                            onNavigate(`/clinics/${cl.id}`);
                          }}
                          className="font-label text-label-sm text-clinical-teal hover:text-clinical-teal-hover"
                        >
                          Manage →
                        </a>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td
                      colSpan={7}
                      className="py-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant"
                    >
                      No clinics match the current filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {drawerOpen && (
        <div
          className="fixed inset-0 bg-obsidian/30 z-40 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Onboard Clinic"
        >
          <aside className="w-full max-w-md bg-light-surface border-l border-light-outline-variant min-h-screen flex flex-col justify-between z-50 anim-surface-enter">
            <form
              onSubmit={(e) => void handleOnboard(e)}
              className="flex flex-col justify-between h-full"
            >
              <div className="p-gutter-xl flex flex-col gap-gutter-lg overflow-y-auto">
                <div className="flex items-center justify-between border-b border-light-outline-variant pb-gutter-md">
                  <div>
                    <h2 className="font-headline text-headline-md text-light-on-surface">
                      Onboard Clinic
                    </h2>
                    <p className="font-body text-body-sm text-light-on-surface-variant">
                      Provision workspace &amp; starting docks.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(false)}
                    aria-label="Close drawer"
                    className="w-9 h-9 rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container flex items-center justify-center text-light-on-surface-variant"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-gutter-md">
                  <label className="flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface">
                      Clinic Name
                    </span>
                    <input
                      type="text"
                      required
                      placeholder="Asha Polyclinic"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface focus:border-clinical-teal"
                    />
                  </label>
                  <label className="flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface">City</span>
                    <input
                      type="text"
                      placeholder="Bengaluru"
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface focus:border-clinical-teal"
                    />
                  </label>
                </div>

                <label className="flex flex-col gap-gutter-xs">
                  <span className="font-label text-label-sm text-light-on-surface">
                    Owner Email (OTP Sign-In)
                  </span>
                  <input
                    type="email"
                    required
                    placeholder="owner@clinic.example"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface font-mono text-mono-sm text-light-on-surface focus:border-clinical-teal"
                  />
                </label>

                <div className="grid grid-cols-2 gap-gutter-md">
                  <label className="flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface">
                      Base Plan
                    </span>
                    <select
                      value={planId}
                      onChange={(e) => setPlanId(e.target.value)}
                      className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface focus:border-clinical-teal"
                    >
                      {plans.length === 0 ? (
                        <option value="">Default MVP plan</option>
                      ) : (
                        plans.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({formatInrPaise(p.monthly_price_paise)}/mo)
                          </option>
                        ))
                      )}
                    </select>
                  </label>

                  <label className="flex flex-col gap-gutter-xs">
                    <span className="font-label text-label-sm text-light-on-surface">
                      India Region
                    </span>
                    <select
                      value={dataRegion}
                      onChange={(e) =>
                        setDataRegion(e.target.value as 'ap-mumbai-1' | 'ap-hyderabad-1')
                      }
                      className="min-h-[40px] px-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface font-body text-body-sm text-light-on-surface focus:border-clinical-teal"
                    >
                      <option value="ap-mumbai-1">Mumbai (ap-mumbai-1)</option>
                      <option value="ap-hyderabad-1">Hyderabad (ap-hyderabad-1)</option>
                    </select>
                  </label>
                </div>

                <div className="flex flex-col gap-gutter-sm">
                  <span className="font-label text-label-sm text-light-on-surface">
                    Starting Docks
                  </span>
                  <div className="border border-light-outline-variant rounded-xl divide-y divide-light-outline-variant">
                    {STARTING_DOCK_OPTIONS.map((opt) => (
                      <div key={opt.id} className="px-gutter-md py-gutter-sm">
                        <DockToggleSwitch
                          label={opt.label}
                          description={opt.description}
                          checked={Boolean(selectedDocks[opt.id])}
                          onChange={(checked) =>
                            setSelectedDocks((prev) => ({ ...prev, [opt.id]: checked }))
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <LiveSidebarPreview items={previewItems} />
              </div>

              <div className="p-gutter-xl border-t border-light-outline-variant bg-light-surface flex items-center justify-end gap-gutter-sm">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="min-h-[40px] px-gutter-md rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[40px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm disabled:opacity-60"
                >
                  {submitting ? 'Creating…' : 'Create Clinic'}
                </button>
              </div>
            </form>
          </aside>
        </div>
      )}
    </div>
  );
}
