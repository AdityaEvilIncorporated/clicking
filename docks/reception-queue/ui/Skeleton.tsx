import { SkeletonRows } from '@clinic-os/ui';

// Zero-CLS placeholder while the page chunk loads.
export function Skeleton() {
  return (
    <div className="p-5">
      <SkeletonRows rows={4} label="Loading the front desk" />
    </div>
  );
}
