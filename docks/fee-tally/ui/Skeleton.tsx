import { SkeletonRows } from '@clinic-os/ui';

// Zero-CLS placeholder while the page chunk loads.
export function FeeTallySkeleton() {
  return <SkeletonRows label="Loading fee tally" />;
}
