import { SelectField, WordAction } from '@clinic-os/ui';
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
    <div className="flex flex-col gap-6">
      <section aria-label="Status" className="flex flex-wrap items-end gap-6 bg-soma-wash p-4">
        <SelectField
          label="Subscription status"
          value={subStatus}
          onChange={(e) => setSubStatus(e.target.value as SubscriptionStatus)}
        >
          <option value="active">Active</option>
          <option value="trialing">Trial</option>
          <option value="past_due">Past due</option>
          <option value="cancelled">Cancelled</option>
        </SelectField>
        <WordAction onClick={() => void saveSubscription()}>Save Status</WordAction>
      </section>
      {canChange && <DealEditor detail={detail} onSaved={onDealSaved} />}
    </div>
  );
}
