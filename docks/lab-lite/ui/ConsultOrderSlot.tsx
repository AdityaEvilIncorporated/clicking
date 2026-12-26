import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { UuidParamSchema } from '../api/schemas';
import { OrderForm } from './OrderForm';

const idProp = (v: unknown): string | null => {
  const parsed = UuidParamSchema.safeParse(v);
  return parsed.success ? parsed.data : null;
};

/**
 * `consult.actions`: order tests for the patient on screen. The page passes the visit id; the API
 * takes the patient from that visit. If the page also passes a patient id, the API refuses the
 * order when the two differ. Nothing here can pick another patient.
 */
export default function ConsultOrderSlot(props: DockSlotProps = {}) {
  const encounterId = idProp(props.encounterId);
  const suggestedTests = Array.isArray(props.investigations)
    ? props.investigations.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : undefined;
  const onSyncTests =
    typeof props.onAddInvestigations === 'function'
      ? (names: string[]) => (props.onAddInvestigations as (names: string[]) => void)(names)
      : undefined;
  // Keyed on the visit so ticked tests can never carry over to the next patient.
  return encounterId ? (
    <div className="mt-1 bg-soma-wash p-3">
      <OrderForm
        plain
        key={encounterId}
        encounterId={encounterId}
        patientId={idProp(props.patientId)}
        {...(suggestedTests ? { suggestedTests } : {})}
        {...(onSyncTests ? { onSyncTests } : {})}
      />
    </div>
  ) : null;
}
