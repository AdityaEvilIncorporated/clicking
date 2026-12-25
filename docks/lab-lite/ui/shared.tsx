import type { LabOrderSummary, OrderFulfillment, OrderStatus } from '../api/schemas';

export const STATUS_LABEL: Record<OrderStatus, string> = {
  ordered: 'Ordered',
  collected: 'Sample collected',
  resulted: 'Result ready',
  shared: 'Shared',
  reviewed: 'Done (outside lab)',
  cancelled: 'Cancelled',
};

export const FULFILLMENT_LABEL: Record<OrderFulfillment, string> = {
  in_clinic: 'Clinic lab',
  outside: 'Outside lab',
};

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
    <p role="alert" className="font-soma text-soma-md font-semibold text-soma-red">
      {text}
    </p>
  );
}
