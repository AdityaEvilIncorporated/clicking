import { MessageCircle, Printer } from 'lucide-react';
import { formatAgeSex, formatWaitMinutes, type PrintTrayItemDto } from './types';

export interface PrintTrayColumnProps {
  items: PrintTrayItemDto[];
  onPrint: (prescriptionId: string) => Promise<void>;
  onWhatsApp: (prescriptionId: string) => Promise<void>;
}

export function PrintTrayColumn({ items, onPrint, onWhatsApp }: PrintTrayColumnProps) {
  return (
    <section
      aria-label="Ready to print tray"
      className="lg:col-span-3 bg-light-surface border-l border-light-outline-variant p-gutter-lg flex flex-col gap-gutter-md"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-title text-title-md text-light-on-surface">Ready to Print</h2>
        <span className="font-mono text-mono-sm text-light-on-surface-variant tabular-nums">
          {items.length}
        </span>
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-light-outline-variant bg-light-surface-container-low p-gutter-md font-body text-body-sm text-light-on-surface-variant">
          Approved prescriptions appear here live as doctors sign them.
        </div>
      ) : (
        items.map((item) => {
          const badge = formatAgeSex(item.patient_age_years, item.patient_sex);
          const minsAgo = formatWaitMinutes(item.approved_at);
          return (
            <div
              key={item.prescription_id}
              className="bg-light-surface-container-low border border-light-outline-variant rounded-xl p-gutter-md flex flex-col gap-gutter-sm anim-surface-enter"
            >
              <div>
                <p className="font-label text-label-lg text-light-on-surface">
                  {item.patient_name}
                  {badge ? ` · ${badge}` : ''}
                </p>
                <p className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
                  {`Signed ${minsAgo}m ago · ${item.medication_count} medicines`}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-gutter-xs">
                <button
                  type="button"
                  onClick={() => void onPrint(item.prescription_id)}
                  className="min-h-[40px] rounded-lg bg-light-primary text-light-on-primary hover:bg-clinical-teal-hover font-label text-label-sm inline-flex items-center justify-center gap-1.5 transition-colors duration-state-change"
                >
                  <Printer className="w-4 h-4" aria-hidden="true" />
                  Print
                </button>
                <button
                  type="button"
                  onClick={() => void onWhatsApp(item.prescription_id)}
                  className="min-h-[40px] rounded-lg border border-light-outline-variant bg-light-surface hover:bg-light-surface-container font-label text-label-sm text-light-on-surface inline-flex items-center justify-center gap-1.5 transition-colors duration-state-change"
                >
                  <MessageCircle className="w-4 h-4" aria-hidden="true" />
                  WhatsApp
                </button>
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}
