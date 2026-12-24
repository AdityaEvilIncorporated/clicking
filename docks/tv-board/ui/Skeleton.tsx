import { SkeletonRows } from '@clinic-os/ui';

// Zero-CLS placeholder while the page chunk loads.
export function Skeleton() {
  return <SkeletonRows rows={4} label="Loading Waiting Room TV" />;
}
