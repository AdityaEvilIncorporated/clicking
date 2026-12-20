import { TableSkeleton } from '@clinic-os/ui';

// Zero-CLS placeholder while the page chunk loads.
export function Skeleton() {
  return <TableSkeleton rows={3} />;
}
