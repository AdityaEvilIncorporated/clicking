import type { LabOrderSummary, OrderStatus } from '../api/schemas';

export const STATUS_LABEL: Record<OrderStatus, string> = {
  ordered: 'Ordered',
  collected: 'Sample collected',
  resulted: 'Result ready',
  shared: 'Shared',
  cancelled: 'Cancelled',
};

// The approved Soma rules with the tokens that exist today: one filled button per area, other
// actions are plain words, fields are one underline. T-075 swaps in the shared Soma components.
export const PRIMARY_BUTTON =
  'min-h-[42px] px-gutter-lg rounded bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary font-label text-label-lg whitespace-nowrap disabled:opacity-50 transition-colors duration-state-change';
export const LINK_BUTTON =
  'min-h-[42px] font-label text-label-lg text-clinical-teal whitespace-nowrap hover:underline disabled:opacity-50';
export const FIELD =
  'w-full min-h-[38px] border-0 border-b border-light-outline bg-transparent font-body text-title-md text-light-on-surface focus:outline-none focus:border-clinical-teal focus:border-b-2';

/** "Test Asha, 40 F" */
export function patientLabel(
  o: Pick<LabOrderSummary, 'patient_name' | 'patient_age' | 'patient_sex'>,
) {
  const sex = o.patient_sex === 'male' ? 'M' : o.patient_sex === 'female' ? 'F' : '';
  const about = [o.patient_age ?? '', sex].filter((x) => x !== '').join(' ');
  return about ? `${o.patient_name}, ${about}` : o.patient_name;
}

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
