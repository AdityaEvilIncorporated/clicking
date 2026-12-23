import { useState, type FormEvent } from 'react';
import { DockToggleSwitch, LiveSidebarPreview, type SidebarPreviewItem } from '@clinic-os/ui';
import { X } from 'lucide-react';
import { formatInrPaise, onboardAdminClinic, type AdminPlan } from '../../lib/admin-api';

const STARTING_DOCK_OPTIONS = [
  { id: 'ambient-scribe', label: 'Ambient AI Scribe', description: 'Voice → structured RxDraft' },
  { id: 'reception-queue', label: 'Reception Queue', description: 'Walk-in & token desk' },
  { id: 'mini-pharmacy', label: 'Mini Pharmacy', description: 'FEFO & H1 log' },
  { id: 'fee-tally', label: 'Fee Tally', description: 'Cash & UPI day close' },
] as const;

export interface OnboardDrawerProps {
  /** The drawer stays mounted while closed, so a half-filled form is kept. */
  open: boolean;
  plans: AdminPlan[];
  onClose: () => void;
  onError: (message: string | null) => void;
  onNavigate: (path: string) => void;
}

export function OnboardDrawer({ open, plans, onClose, onError, onNavigate }: OnboardDrawerProps) {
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
      onError('Clinic name and owner email are required');
      return;
    }
    setSubmitting(true);
    onError(null);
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
      onClose();
      setName('');
      setCity('');
      setOwnerEmail('');
      onNavigate(`/clinics/${created.clinic.id}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Unable to onboard clinic');
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) return null;

  return (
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
                onClick={onClose}
                aria-label="Close drawer"
                className="w-9 h-9 rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container flex items-center justify-center text-light-on-surface-variant"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-gutter-md">
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface">Clinic Name</span>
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
                <span className="font-label text-label-sm text-light-on-surface">Base Plan</span>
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
                <span className="font-label text-label-sm text-light-on-surface">India Region</span>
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
              <span className="font-label text-label-sm text-light-on-surface">Starting Docks</span>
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
              onClick={onClose}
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
  );
}
