import { DockSlot } from '@clinic-os/dock-sdk/react';
import { ArrowDown, ArrowUp, GripVertical, SkipForward, X } from 'lucide-react';
import { useState } from 'react';
import { EmptyQueueState, cn } from '@clinic-os/ui';
import {
  formatAgeSex,
  formatToken,
  formatWaitMinutes,
  type DoctorOptionDto,
  type QueueItemDto,
} from './types';

export interface LiveQueueColumnProps {
  doctors: DoctorOptionDto[];
  inCabin: QueueItemDto[];
  waiting: QueueItemDto[];
  avgWaitMinutes: number;
  tokenPrefix: string;
  onFocusCheckIn: () => void;
  onCallNext: (encounterId: string) => Promise<void>;
  onSkip: (encounterId: string) => Promise<void>;
  onCancel: (encounterId: string) => Promise<void>;
  onReorder: (orderedIds: string[]) => Promise<void>;
}

function summarizeCardMeta(item: QueueItemDto): string {
  const parts = [`Waiting ${formatWaitMinutes(item.created_at)}m`];
  const hasVitals = Object.keys(item.vitals ?? {}).length > 0;
  if (hasVitals) parts.push('Vitals');
  if (item.fee_status === 'upi') parts.push('UPI ready');
  else if (item.fee_status === 'cash') parts.push('Cash paid');
  else parts.push('Fee due');
  if (!item.consent_ambient) parts.push('Audio consent off');
  return parts.join(' · ');
}

export function LiveQueueColumn({
  doctors,
  inCabin,
  waiting,
  avgWaitMinutes,
  tokenPrefix,
  onFocusCheckIn,
  onCallNext,
  onSkip,
  onCancel,
  onReorder,
}: LiveQueueColumnProps) {
  const [doctorFilter, setDoctorFilter] = useState<string>('all');
  const [draggedId, setDraggedId] = useState<string | null>(null);

  const visibleInCabin =
    doctorFilter === 'all' ? inCabin : inCabin.filter((x) => x.doctor_id === doctorFilter);
  const visibleWaiting =
    doctorFilter === 'all' ? waiting : waiting.filter((x) => x.doctor_id === doctorFilter);

  const moveItem = async (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const ids = waiting.map((x) => x.encounter_id);
    const fromIdx = ids.indexOf(fromId);
    const toIdx = ids.indexOf(toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...ids];
    const [moved] = next.splice(fromIdx, 1);
    if (!moved) return;
    next.splice(toIdx, 0, moved);
    await onReorder(next);
  };

  const shiftItem = async (encounterId: string, delta: -1 | 1) => {
    const ids = waiting.map((x) => x.encounter_id);
    const idx = ids.indexOf(encounterId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= ids.length) return;
    const targetId = ids[targetIdx];
    if (targetId) await moveItem(encounterId, targetId);
  };

  const doctorNameOf = (id: string | null) =>
    doctors.find((d) => d.id === id)?.name ?? 'Duty Doctor';

  return (
    <section
      aria-label="Live queue"
      className="lg:col-span-5 p-gutter-lg flex flex-col gap-gutter-md"
    >
      <div className="flex items-center justify-between gap-gutter-sm flex-wrap">
        <div className="inline-flex items-center rounded-lg bg-light-surface border border-light-outline-variant p-gutter-xs">
          <button
            type="button"
            onClick={() => setDoctorFilter('all')}
            className={cn(
              'px-gutter-sm py-gutter-xs rounded font-label text-label-sm transition-colors duration-state-change',
              doctorFilter === 'all'
                ? 'bg-light-primary-container text-light-on-primary-container'
                : 'text-light-on-surface-variant hover:text-light-on-surface',
            )}
          >
            All ({inCabin.length + waiting.length})
          </button>
          {doctors.map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => setDoctorFilter(d.id)}
              className={cn(
                'px-gutter-sm py-gutter-xs rounded font-label text-label-sm transition-colors duration-state-change',
                doctorFilter === d.id
                  ? 'bg-light-primary-container text-light-on-primary-container'
                  : 'text-light-on-surface-variant hover:text-light-on-surface',
              )}
            >
              {d.name}
            </button>
          ))}
        </div>
        <span className="font-body text-body-sm text-light-on-surface-variant tabular-nums">
          Avg wait {avgWaitMinutes}m
        </span>
      </div>

      {visibleInCabin.map((item) => {
        const badge = formatAgeSex(item.patient_age_years, item.patient_sex);
        return (
          <div
            key={item.encounter_id}
            data-testid="in-cabin-card"
            className="bg-light-surface border-2 border-light-primary rounded-xl p-gutter-md flex items-center justify-between shadow-card anim-surface-enter"
          >
            <div className="flex items-center gap-gutter-md">
              <span className="font-mono font-semibold text-title-md text-light-primary tabular-nums">
                {formatToken(item.token_number, tokenPrefix)}
              </span>
              <div>
                <p className="font-label text-label-lg text-light-on-surface">
                  {item.patient_name}
                  {badge ? ` · ${badge}` : ''}
                </p>
                <p className="font-body text-body-sm text-light-on-surface-variant">
                  In Cabin · {doctorNameOf(item.doctor_id)}
                </p>
              </div>
            </div>
            <span className="px-gutter-sm py-gutter-xs rounded-full bg-safety-green-bg text-on-safety-green-bg font-label text-label-sm">
              In Cabin
            </span>
          </div>
        );
      })}

      {visibleWaiting.length === 0 && visibleInCabin.length === 0 ? (
        <EmptyQueueState
          title="No patients waiting"
          shortcutKey="N"
          guidancePrefix="Press"
          guidanceSuffix="to check in a walk-in patient."
          actionLabel="Quick Check-In"
          onAction={onFocusCheckIn}
        />
      ) : visibleWaiting.length === 0 ? (
        <div className="rounded-xl border border-light-outline-variant bg-light-surface p-gutter-lg text-center font-body text-body-sm text-light-on-surface-variant">
          No waiting tokens right now.
        </div>
      ) : (
        <div
          data-testid="waiting-queue-list"
          className="bg-light-surface border border-light-outline-variant rounded-xl divide-y divide-light-outline-variant tabular-nums"
        >
          {visibleWaiting.map((item, idx) => {
            const badge = formatAgeSex(item.patient_age_years, item.patient_sex);
            return (
              <div
                key={item.encounter_id}
                data-encounter-id={item.encounter_id}
                draggable
                onDragStart={() => setDraggedId(item.encounter_id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (draggedId) void moveItem(draggedId, item.encounter_id);
                  setDraggedId(null);
                }}
                className="p-gutter-md flex items-center justify-between gap-gutter-sm group hover:bg-light-surface-container-low anim-surface-enter"
              >
                <div className="flex items-center gap-gutter-sm min-w-0">
                  <GripVertical
                    className="w-4 h-4 text-light-outline shrink-0 cursor-grab"
                    aria-hidden="true"
                  />
                  <span className="font-mono text-label-lg text-light-on-surface-variant shrink-0">
                    {formatToken(item.token_number, tokenPrefix)}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-gutter-xs flex-wrap">
                      <p className="font-label text-label-lg text-light-on-surface truncate">
                        {item.patient_name}
                        {badge ? ` · ${badge}` : ''}
                      </p>
                      <DockSlot name="queue.card.badge" />
                    </div>
                    <p className="font-body text-body-sm text-light-on-surface-variant truncate">
                      {summarizeCardMeta(item)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-gutter-xs shrink-0">
                  <button
                    type="button"
                    aria-label={`Move ${item.patient_name} up`}
                    disabled={idx === 0}
                    onClick={() => void shiftItem(item.encounter_id, -1)}
                    className="min-h-[36px] w-8 rounded border border-transparent hover:border-light-outline-variant flex items-center justify-center text-light-on-surface-variant disabled:opacity-30"
                  >
                    <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${item.patient_name} down`}
                    disabled={idx === visibleWaiting.length - 1}
                    onClick={() => void shiftItem(item.encounter_id, 1)}
                    className="min-h-[36px] w-8 rounded border border-transparent hover:border-light-outline-variant flex items-center justify-center text-light-on-surface-variant disabled:opacity-30"
                  >
                    <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void onCallNext(item.encounter_id)}
                    className="min-h-[36px] px-gutter-sm rounded border border-light-outline-variant font-label text-label-sm text-light-on-surface hover:border-light-primary transition-colors duration-state-change"
                  >
                    Call Next
                  </button>
                  <button
                    type="button"
                    title="Skip"
                    aria-label={`Skip ${item.patient_name}`}
                    onClick={() => void onSkip(item.encounter_id)}
                    className="min-h-[36px] px-2 rounded border border-transparent hover:border-light-outline-variant text-light-on-surface-variant hover:text-light-on-surface flex items-center justify-center"
                  >
                    <SkipForward className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    title="Cancel"
                    aria-label={`Cancel ${item.patient_name}`}
                    onClick={() => void onCancel(item.encounter_id)}
                    className="min-h-[36px] px-2 rounded border border-transparent hover:border-safety-red/30 text-light-on-surface-variant hover:text-safety-red flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
