import type { OrderStatus } from '../api/schemas';

export const STATUS_LABEL: Record<OrderStatus, string> = {
  ordered: 'Ordered',
  collected: 'Sample collected',
  resulted: 'Result ready',
  shared: 'Shared',
  cancelled: 'Cancelled',
};

export const PRIMARY_BUTTON =
  'min-h-[40px] px-gutter-lg rounded bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-lg disabled:opacity-50 transition-colors duration-state-change';
export const LINK_BUTTON =
  'min-h-[40px] font-label text-label-lg text-clinical-teal hover:underline disabled:opacity-50';
export const FIELD =
  'w-full min-h-[40px] px-gutter-sm rounded border border-light-outline bg-light-surface font-body text-body-md text-light-on-surface';

export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

export function ErrorNote({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="font-body text-body-md text-safety-red">
      {text}
    </p>
  );
}
