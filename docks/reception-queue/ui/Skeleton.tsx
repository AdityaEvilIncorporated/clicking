import { QueueSkeleton } from '@clinic-os/ui';

// Zero-CLS placeholder while the page chunk loads.
export function Skeleton() {
  return (
    <div className="p-gutter-lg max-w-6xl mx-auto">
      <QueueSkeleton rows={4} />
    </div>
  );
}
