import { SkeletonRows } from '@clinic-os/ui';

// Zero-CLS placeholder while the page chunk loads.
export function Skeleton() {
  return <SkeletonRows label="Loading bills" />;
}
