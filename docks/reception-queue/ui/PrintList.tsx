import { LongList, WordAction } from '@clinic-os/ui';
import { formatAgeSex, formatWaitMinutes, type PrintTrayItemDto } from './types';

export interface PrintListProps {
  items: PrintTrayItemDto[];
  onPrint: (prescriptionId: string) => Promise<void>;
  onWhatsApp: (prescriptionId: string) => Promise<void>;
}

export function PrintList({ items, onPrint, onWhatsApp }: PrintListProps) {
  if (items.length === 0) {
    return (
      <p className="px-4 py-3 text-soma-lg text-soma-muted">
        Approved prescriptions appear here live as doctors sign them.
      </p>
    );
  }
  return (
    <LongList
      label="Prescriptions to print"
      items={items}
      itemKey={(item) => item.prescription_id}
      renderItem={(item) => {
        const age = formatAgeSex(item.patient_age_years, item.patient_sex);
        return (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 py-2">
            <div className="min-w-0 flex-1 basis-40">
              <p className="break-words text-soma-lg font-semibold">
                {age ? `${item.patient_name}, ${age}` : item.patient_name}
              </p>
              <p className="text-soma-sm text-soma-muted">
                {`Signed ${formatWaitMinutes(item.approved_at)} min ago · ${item.medication_count} medicines`}
              </p>
            </div>
            <WordAction onClick={() => void onPrint(item.prescription_id)}>Print</WordAction>
            <WordAction onClick={() => void onWhatsApp(item.prescription_id)}>WhatsApp</WordAction>
          </div>
        );
      }}
    />
  );
}
