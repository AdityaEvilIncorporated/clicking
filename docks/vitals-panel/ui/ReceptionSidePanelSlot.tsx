import type { DockSlotProps } from '@clinic-os/dock-sdk/react';
import { UuidParamSchema } from '../api/schemas';
import { VitalsEntryForm } from './VitalsEntryForm';

/**
 * `reception.side-panel`: the vitals of one visit, opened from that patient's row in the queue. It
 * never picks a patient itself: without a visit it shows nothing.
 */
export default function ReceptionSidePanelSlot(props: DockSlotProps = {}) {
  const patientId = UuidParamSchema.safeParse(props.patientId);
  const encounterId = UuidParamSchema.safeParse(props.encounterId);
  if (!patientId.success || !encounterId.success) return null;
  const onSaved = typeof props.onSaved === 'function' ? (props.onSaved as () => void) : undefined;
  const onCancel =
    typeof props.onCancel === 'function' ? (props.onCancel as () => void) : undefined;
  return (
    <div data-vitals-reception-slot="" className="max-w-2xl">
      <VitalsEntryForm
        key={encounterId.data}
        patientId={patientId.data}
        encounterId={encounterId.data}
        {...(onCancel ? { onCancel } : {})}
        {...(onSaved ? { onRecorded: () => onSaved() } : {})}
      />
    </div>
  );
}
