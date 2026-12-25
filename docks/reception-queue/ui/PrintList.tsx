import { LongList, WordAction } from '@clinic-os/ui';
import { useState } from 'react';
import { formatAgeSex, formatWaitMinutes, type PrintTrayItemDto } from './types';

export interface PrintListProps {
  items: PrintTrayItemDto[];
  /** Resolves when the print window was opened; rejects with a sentence when it wasn't. */
  onPrint: (prescriptionId: string) => Promise<void>;
  /** The person says the paper came out: only then does it leave the list. */
  onPrinted: (prescriptionId: string) => Promise<void>;
  onWhatsApp: (prescriptionId: string) => Promise<void>;
}

type Row =
  | { state: 'busy' | 'opened' }
  | { state: 'failed'; problem: string; again: (prescriptionId: string) => void };

export function PrintList({ items, onPrint, onPrinted, onWhatsApp }: PrintListProps) {
  const [rows, setRows] = useState<Record<string, Row | undefined>>({});
  const setRow = (id: string, row: Row | undefined) => setRows((prev) => ({ ...prev, [id]: row }));

  const run = async (
    id: string,
    action: () => Promise<void>,
    after: Row | undefined,
    again: (prescriptionId: string) => void,
  ) => {
    setRow(id, { state: 'busy' });
    try {
      await action();
      setRow(id, after);
    } catch (err) {
      const problem = err instanceof Error ? err.message : 'That did not work.';
      setRow(id, { state: 'failed', problem, again });
    }
  };
  const print = (id: string) => void run(id, () => onPrint(id), { state: 'opened' }, print);
  const whatsApp = (id: string) => void run(id, () => onWhatsApp(id), undefined, whatsApp);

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
        const id = item.prescription_id;
        const row = rows[id];
        const busy = row?.state === 'busy';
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
            <WordAction disabled={busy} onClick={() => print(id)}>
              Print
            </WordAction>
            <WordAction disabled={busy} onClick={() => whatsApp(id)}>
              WhatsApp
            </WordAction>
            {row?.state === 'opened' && (
              <div role="status" className="flex basis-full flex-wrap items-center gap-x-6">
                <span>The print window opened. Did the paper come out?</span>
                <WordAction onClick={() => void onPrinted(id)}>Yes, printed</WordAction>
                <WordAction onClick={() => print(id)}>Print again</WordAction>
              </div>
            )}
            {row?.state === 'failed' && (
              <div role="alert" className="flex basis-full flex-wrap items-center gap-x-6">
                <span className="font-semibold text-soma-red">{row.problem}</span>
                <WordAction onClick={() => row.again(id)}>Try again</WordAction>
              </div>
            )}
          </div>
        );
      }}
    />
  );
}
