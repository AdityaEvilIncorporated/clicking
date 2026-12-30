import { DockSlot, useDock } from '@clinic-os/dock-sdk/react';
import { useCallback, useState } from 'react';
import { Dialog, FilledButton, LongList, TravellingToken, WordAction, cn } from '@clinic-os/ui';
import { canTakeFee, feeLabel } from './payment';
import {
  formatAgeSex,
  formatToken,
  formatWaitMinutes,
  type DoctorOptionDto,
  type QueueItemDto,
} from './types';

export interface QueueListProps {
  doctors: DoctorOptionDto[];
  /** 'all' or a doctor id. */
  doctorFilter: string;
  inCabin: QueueItemDto[];
  waiting: QueueItemDto[];
  tokenPrefix: string;
  /** false: only calling patients in is offered. */
  frontDesk?: boolean;
  onCallNext: (item: QueueItemDto) => Promise<void>;
  onTakePayment: (item: QueueItemDto) => void;
  onPrintBill?: ((invoiceId: string) => void) | undefined;
  onSkip: (item: QueueItemDto) => Promise<void>;
  onCancel: (item: QueueItemDto) => Promise<void>;
  onReorder: (orderedIds: string[]) => Promise<void>;
  onVitalsSaved: (item: QueueItemDto) => Promise<void>;
}

const personLine = (item: QueueItemDto) => {
  const age = formatAgeSex(item.patient_age_years, item.patient_sex);
  return age ? `${item.patient_name}, ${age}` : item.patient_name;
};

function detailLine(item: QueueItemDto): string {
  const parts = [`Waiting ${formatWaitMinutes(item.created_at)} min`];
  if (Object.keys(item.vitals ?? {}).length > 0) parts.push('Vitals taken');
  if (!item.consent_ambient) parts.push('Audio consent off');
  return parts.join(' · ');
}

export function QueueList({
  doctors,
  doctorFilter,
  inCabin,
  waiting,
  tokenPrefix,
  frontDesk = true,
  onCallNext,
  onTakePayment,
  onPrintBill,
  onSkip,
  onCancel,
  onReorder,
  onVitalsSaved,
}: QueueListProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [vitalsId, setVitalsId] = useState<string | null>(null);
  const takesVitals = useDock('vitals-panel').enabled;
  /** The token that was asked to be cancelled and waits for a yes. */
  const [asking, setAsking] = useState<QueueItemDto | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [calling, setCalling] = useState(false);

  const mine = useCallback(
    (x: QueueItemDto) => doctorFilter === 'all' || x.doctor_id === doctorFilter,
    [doctorFilter],
  );
  const shownInCabin = inCabin.filter(mine);
  const shownWaiting = waiting.filter(mine);
  const next = shownWaiting[0];

  const callNext = async (item: QueueItemDto) => {
    setCalling(true);
    try {
      await onCallNext(item);
    } finally {
      setCalling(false);
    }
  };

  const move = async (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const ids = waiting.map((x) => x.encounter_id);
    const to = ids.indexOf(toId);
    const from = ids.indexOf(fromId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, fromId);
    await onReorder(ids);
  };

  const doctorLabel = (id: string | null) => {
    const doc = doctors.find((d) => d.id === id);
    if (!doc) return 'the doctor';
    return doc.cabin ? `${doc.name} · ${doc.cabin}` : doc.name;
  };

  /** Tokens of different doctors are mixed in the list, so each says whose it is. */
  const severalShown = doctors.length > 1 && doctorFilter === 'all';

  const takePayment = (item: QueueItemDto) => (
    <WordAction
      aria-label={`Take payment: ${item.patient_name}`}
      onClick={() => onTakePayment(item)}
    >
      Take payment
    </WordAction>
  );

  const renderRow = (item: QueueItemDto) => {
    const id = item.encounter_id;
    const index = shownWaiting.indexOf(item);
    const above = shownWaiting[index - 1];
    const below = shownWaiting[index + 1];
    const fee = feeLabel(item);
    const open = openId === id;
    return (
      <div
        data-encounter-id={id}
        // Not while typing in the row: dragging would stop text from being selected.
        draggable={frontDesk && vitalsId !== id}
        onDragStart={() => setDraggedId(id)}
        onDragOver={(e) => e.preventDefault()}
        onDrop={() => {
          if (draggedId) void move(draggedId, id);
          setDraggedId(null);
        }}
        className="min-w-0 flex-1 py-2"
      >
        <div className="flex flex-wrap items-center gap-x-4">
          <span className="w-14 shrink-0 font-soma-head text-[22px] leading-7">
            <TravellingToken id={id}>{formatToken(item.token_number, tokenPrefix)}</TravellingToken>
          </span>
          <div className="min-w-0 flex-1 basis-40">
            <p className="break-words text-soma-lg font-semibold">
              {personLine(item)}{' '}
              {item.patient_code ? (
                <span className="text-soma-sm font-normal tabular-nums text-soma-muted">
                  {`ID: ${item.patient_code}`}
                </span>
              ) : null}{' '}
              <DockSlot name="queue.card.badge" />
            </p>
            <p className="text-soma-sm text-soma-muted">
              {severalShown && `${item.doctor_id ? doctorLabel(item.doctor_id) : 'Any doctor'} · `}
              {detailLine(item)}
            </p>
          </div>
          {frontDesk && (
            <span className={cn('w-28', fee.due && 'font-semibold text-soma-amber')}>
              {fee.text}
            </span>
          )}
          {frontDesk && (
            // Kept when empty, so that the fees stay in one column.
            <span className="empty:hidden sm:w-28 sm:empty:block">
              {canTakeFee(item)
                ? takePayment(item)
                : onPrintBill &&
                  item.invoice_id && (
                    <WordAction
                      aria-label={`Print bill: ${item.patient_name}`}
                      onClick={() => {
                        if (item.invoice_id) onPrintBill(item.invoice_id);
                      }}
                    >
                      Print bill
                    </WordAction>
                  )}
            </span>
          )}
          <WordAction
            aria-expanded={open}
            aria-label={`${open ? 'Close' : 'More'}: ${item.patient_name}`}
            onClick={() => {
              setOpenId(open ? null : id);
              setVitalsId(null);
            }}
            className="ml-auto sm:ml-0"
          >
            {open ? 'Close' : 'More'}
          </WordAction>
        </div>
        {open && (
          <div className="soma-in flex flex-wrap gap-x-6 sm:pl-[72px]">
            <WordAction onClick={() => void callNext(item)}>Call now</WordAction>
            {takesVitals && vitalsId !== id && (
              <WordAction onClick={() => setVitalsId(id)}>Add vitals</WordAction>
            )}
            {frontDesk && canTakeFee(item) && onPrintBill && item.invoice_id && (
              <WordAction
                aria-label={`Print bill: ${item.patient_name}`}
                onClick={() => {
                  if (item.invoice_id) onPrintBill(item.invoice_id);
                }}
              >
                Print bill
              </WordAction>
            )}
            {frontDesk && (
              <>
                <WordAction
                  disabled={!above}
                  onClick={() => above && void move(id, above.encounter_id)}
                >
                  Move up
                </WordAction>
                <WordAction
                  disabled={!below}
                  onClick={() => below && void move(id, below.encounter_id)}
                >
                  Move down
                </WordAction>
                <WordAction onClick={() => void onSkip(item)}>Skip</WordAction>
                <WordAction
                  onClick={() => setAsking(item)}
                  className="text-soma-red hover:text-soma-red"
                >
                  Cancel token
                </WordAction>
              </>
            )}
          </div>
        )}
        {open && vitalsId === id && (
          <div className="soma-in pb-2 sm:pl-[72px]">
            <DockSlot
              name="reception.side-panel"
              props={{
                patientId: item.patient_id,
                encounterId: id,
                onCancel: () => setVitalsId(null),
                onSaved: () => {
                  setVitalsId(null);
                  setOpenId(null);
                  void onVitalsSaved(item);
                },
              }}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-2">
      {(shownInCabin.length > 0 || next) && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-soma-band px-4 py-3">
          <div className="mr-auto flex min-w-0 flex-col gap-1">
            {shownInCabin.map((item) => (
              <div
                key={item.encounter_id}
                data-testid="in-cabin-card"
                className="flex items-center gap-4"
              >
                <span className="font-soma-head text-[44px] leading-none text-soma-pen">
                  <TravellingToken id={item.encounter_id}>
                    {formatToken(item.token_number, tokenPrefix)}
                  </TravellingToken>
                </span>
                <div className="soma-in min-w-0">
                  <p className="break-words text-soma-h2">
                    {personLine(item)}{' '}
                    {item.patient_code ? (
                      <span className="text-soma-sm font-normal tabular-nums text-soma-muted">
                        {`ID: ${item.patient_code}`}
                      </span>
                    ) : null}
                  </p>
                  <p>With {doctorLabel(item.doctor_id)} now</p>
                </div>
                {frontDesk && canTakeFee(item) && takePayment(item)}
                {frontDesk && onPrintBill && item.invoice_id && (
                  <WordAction
                    aria-label={`Print bill: ${item.patient_name}`}
                    onClick={() => {
                      if (item.invoice_id) onPrintBill(item.invoice_id);
                    }}
                  >
                    Print bill
                  </WordAction>
                )}
              </div>
            ))}
            {shownInCabin.length === 0 && <p className="text-soma-lg">Nobody is in the cabin.</p>}
          </div>
          {next && (
            <FilledButton busy={calling} busyLabel="Calling" onClick={() => void callNext(next)}>
              Call next
            </FilledButton>
          )}
        </div>
      )}

      {shownWaiting.length === 0 ? (
        <p className="px-4 py-3 text-soma-lg text-soma-muted">
          {shownInCabin.length === 0
            ? frontDesk
              ? 'No patients waiting. Press N to check in a walk-in patient.'
              : 'No patients waiting. The front desk adds them.'
            : 'No waiting tokens right now.'}
        </p>
      ) : (
        <div data-testid="waiting-queue-list">
          <LongList
            label="Waiting patients"
            items={shownWaiting}
            itemKey={(item) => item.encounter_id}
            renderItem={renderRow}
          />
        </div>
      )}
      <Dialog
        open={asking !== null}
        title={asking ? `Cancel token ${formatToken(asking.token_number, tokenPrefix)}?` : ''}
        onClose={() => setAsking(null)}
        actions={
          <>
            <WordAction onClick={() => setAsking(null)}>Keep it</WordAction>
            <FilledButton
              onClick={() => {
                if (asking) void onCancel(asking);
                setAsking(null);
              }}
            >
              Cancel token
            </FilledButton>
          </>
        }
      >
        {asking?.patient_name} leaves the queue.{' '}
        {asking &&
          (feeLabel(asking).due
            ? `The ${feeLabel(asking).text.replace(/ due$/, '').toLowerCase()} is no longer asked for.`
            : asking.fee_amount_paise
              ? 'The money already taken is not given back by this.'
              : '')}
      </Dialog>
    </div>
  );
}
