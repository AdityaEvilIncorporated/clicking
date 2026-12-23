import { formatInrPaise, type AdminClinicDetail } from '../../lib/admin-api';

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'cancelled';

export interface BillingTabProps {
  detail: AdminClinicDetail;
  planId: string;
  setPlanId: (planId: string) => void;
  subStatus: SubscriptionStatus;
  setSubStatus: (status: SubscriptionStatus) => void;
  saveSubscription: () => Promise<void>;
}

export function BillingTab({
  detail,
  planId,
  setPlanId,
  subStatus,
  setSubStatus,
  saveSubscription,
}: BillingTabProps) {
  return (
    <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl grid grid-cols-1 md:grid-cols-2 gap-gutter-lg tabular-nums shadow-card">
      <label className="flex flex-col gap-gutter-xs">
        <span className="font-label text-label-sm text-light-on-surface-variant">Base Plan</span>
        <select
          value={planId}
          onChange={(e) => setPlanId(e.target.value)}
          className="min-h-[44px] px-gutter-sm rounded-lg border border-light-outline-variant font-body text-body-md"
        >
          {detail.plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({formatInrPaise(p.monthly_price_paise)}/mo)
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-gutter-xs">
        <span className="font-label text-label-sm text-light-on-surface-variant">
          Subscription Status
        </span>
        <select
          value={subStatus}
          onChange={(e) => setSubStatus(e.target.value as SubscriptionStatus)}
          className="min-h-[44px] px-gutter-sm rounded-lg border border-light-outline-variant font-body text-body-md"
        >
          <option value="active">Active</option>
          <option value="trialing">Trialing</option>
          <option value="past_due">Past Due</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </label>

      <div className="md:col-span-2 flex justify-end">
        <button
          type="button"
          onClick={() => void saveSubscription()}
          className="min-h-[40px] px-gutter-lg rounded-lg bg-clinical-teal text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm"
        >
          Save Plan &amp; Sync
        </button>
      </div>
    </section>
  );
}
