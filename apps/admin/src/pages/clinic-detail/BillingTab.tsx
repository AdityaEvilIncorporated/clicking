import type { AdminClinicDetail } from '../../lib/admin-api';
import { DealEditor } from './DealEditor';

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'cancelled';

export interface BillingTabProps {
  detail: AdminClinicDetail;
  /** Only a Super Admin opens the deal, because of its private notes. */
  canChange: boolean;
  subStatus: SubscriptionStatus;
  setSubStatus: (status: SubscriptionStatus) => void;
  saveSubscription: () => Promise<void>;
  onDealSaved: (message: string) => Promise<void>;
}

export function BillingTab({
  detail,
  canChange,
  subStatus,
  setSubStatus,
  saveSubscription,
  onDealSaved,
}: BillingTabProps) {
  return (
    <div className="flex flex-col gap-gutter-lg">
      <section className="bg-light-surface border border-light-outline-variant rounded-xl p-gutter-xl flex flex-wrap items-end justify-between gap-gutter-lg shadow-card">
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
        <button
          type="button"
          onClick={() => void saveSubscription()}
          className="min-h-[44px] px-gutter-lg rounded-lg border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:bg-light-surface-container"
        >
          Save Status
        </button>
      </section>
      {canChange && <DealEditor detail={detail} onSaved={onDealSaved} />}
    </div>
  );
}
