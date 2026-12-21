import { TableSkeleton } from '@clinic-os/ui';

export function Skeleton() {
  return (
    <TableSkeleton
      rows={4}
      columns={[
        { label: 'Protocol', widthClass: 'w-44' },
        { label: 'Medicines & Advice', widthClass: 'flex-1' },
        { label: 'Used', widthClass: 'w-20', align: 'right' },
      ]}
    />
  );
}
