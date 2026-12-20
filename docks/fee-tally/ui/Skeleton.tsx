import { TableSkeleton } from '@clinic-os/ui';

export function FeeTallySkeleton() {
  return (
    <TableSkeleton
      rows={5}
      columns={[
        { label: 'Token', widthClass: 'w-20' },
        { label: 'Patient', widthClass: 'flex-1' },
        { label: 'Mode', widthClass: 'w-24' },
        { label: 'Amount', widthClass: 'w-24', align: 'right' },
      ]}
    />
  );
}
