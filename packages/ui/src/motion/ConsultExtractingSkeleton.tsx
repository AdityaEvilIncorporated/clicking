import { ChevronDown, Sparkles } from 'lucide-react';
import { cn } from '../utils/cn';

export interface ExtractedMedicineRow {
  id: string;
  name: string;
  frequency: string | null;
  timing: string | null;
  duration: string | null;
}

export interface ConsultExtractedData {
  complaints: string;
  diagnosis: string;
  medicines: ReadonlyArray<ExtractedMedicineRow>;
}

export interface ConsultExtractingSkeletonProps {
  /** 'extracting' renders exact-height zero-CLS shimmers; 'populated' fades in extracted draft. */
  state?: 'extracting' | 'populated';
  data?: ConsultExtractedData;
  onResolveMissing?: (medicineId: string, field: 'frequency' | 'timing' | 'duration') => void;
  caption?: string;
  className?: string;
}

const SHIMMER_MEDICINE_WIDTHS = ['w-40', 'w-32', 'w-44'] as const;

export function ConsultExtractingSkeleton({
  state = 'extracting',
  data,
  onResolveMissing,
  caption = 'Structuring prescription · audio deletes automatically after',
  className,
}: ConsultExtractingSkeletonProps) {
  const isPopulated = state === 'populated' && data !== undefined;
  const rows = isPopulated ? data.medicines.slice(0, 3) : null;

  return (
    <div
      className={cn('flex flex-col gap-gutter-md', className)}
      aria-busy={!isPopulated}
      data-state={isPopulated ? 'populated' : 'extracting'}
    >
      {/* Complaints — exact h-10 (40px) in both states for zero CLS */}
      <div className="flex flex-col gap-gutter-xs">
        <span className="font-label text-label-sm text-light-on-surface-variant">Complaints</span>
        {isPopulated ? (
          <div className="h-10 px-gutter-md rounded-lg bg-light-surface border border-light-outline-variant flex items-center font-body text-body-md text-light-on-surface truncate anim-surface-enter">
            {data.complaints}
          </div>
        ) : (
          <div className="h-10 rounded-lg bg-light-surface-container shimmer-box border border-light-outline-variant" />
        )}
      </div>

      {/* Diagnosis — exact h-10 (40px) in both states for zero CLS */}
      <div className="flex flex-col gap-gutter-xs">
        <span className="font-label text-label-sm text-light-on-surface-variant">Diagnosis</span>
        {isPopulated ? (
          <div className="h-10 w-3/4 px-gutter-md rounded-lg bg-light-surface border border-light-outline-variant flex items-center font-body text-body-md text-light-on-surface truncate anim-surface-enter">
            {data.diagnosis}
          </div>
        ) : (
          <div className="h-10 rounded-lg bg-light-surface-container shimmer-box border border-light-outline-variant w-3/4" />
        )}
      </div>

      {/* 3 Medicine rows — exact h-11 (44px) per row in both states for zero CLS */}
      <div className="flex flex-col gap-gutter-xs">
        <span className="font-label text-label-sm text-light-on-surface-variant">Medicines</span>
        <div className="border border-light-outline-variant rounded-lg divide-y divide-light-outline-variant overflow-hidden">
          {isPopulated && rows
            ? rows.map((med) => (
                <div
                  key={med.id}
                  className="h-11 px-gutter-md flex items-center gap-gutter-md bg-light-surface anim-surface-enter"
                >
                  <span className="font-body text-body-md text-light-on-surface truncate">
                    {med.name}
                  </span>

                  <div className="ml-auto flex items-center gap-gutter-sm shrink-0">
                    {med.frequency === null ? (
                      <button
                        type="button"
                        onClick={() => onResolveMissing?.(med.id, 'frequency')}
                        className="h-7 px-gutter-sm rounded border border-safety-red bg-safety-red-bg/40 text-safety-red font-label text-label-sm inline-flex items-center gap-1 anim-attention-once transition-colors duration-state-change"
                      >
                        <span>Select dose</span>
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="font-mono text-mono-sm tabular-nums text-light-on-surface w-16 text-right">
                        {med.frequency}
                      </span>
                    )}

                    {med.timing === null ? (
                      <button
                        type="button"
                        onClick={() => onResolveMissing?.(med.id, 'timing')}
                        className="h-7 px-gutter-sm rounded border border-safety-red bg-safety-red-bg/40 text-safety-red font-label text-label-sm inline-flex items-center gap-1 anim-attention-once transition-colors duration-state-change"
                      >
                        <span>Timing</span>
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="font-body text-body-sm text-light-on-surface-variant w-20 text-right truncate">
                        {med.timing}
                      </span>
                    )}

                    {med.duration === null ? (
                      <button
                        type="button"
                        onClick={() => onResolveMissing?.(med.id, 'duration')}
                        className="h-7 px-gutter-sm rounded border border-safety-red bg-safety-red-bg/40 text-safety-red font-label text-label-sm inline-flex items-center gap-1 anim-attention-once transition-colors duration-state-change"
                      >
                        <span>Days</span>
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant w-10 text-right">
                        {med.duration}
                      </span>
                    )}
                  </div>
                </div>
              ))
            : SHIMMER_MEDICINE_WIDTHS.map((nameWidth, idx) => (
                <div
                  key={idx}
                  className="h-11 px-gutter-md flex items-center gap-gutter-md bg-light-surface"
                >
                  <div
                    className={cn(
                      'h-3.5 rounded bg-light-surface-container shimmer-box',
                      nameWidth,
                    )}
                  />
                  <div className="h-3.5 w-16 rounded bg-light-surface-container shimmer-box ml-auto" />
                  <div className="h-3.5 w-20 rounded bg-light-surface-container shimmer-box" />
                  <div className="h-3.5 w-10 rounded bg-light-surface-container shimmer-box" />
                </div>
              ))}
        </div>
      </div>

      <p className="min-h-[20px] font-body text-body-sm text-light-on-surface-variant flex items-center gap-gutter-xs">
        <Sparkles className="w-4 h-4 text-ai-indigo shrink-0" aria-hidden="true" />
        <span>
          {isPopulated ? 'Draft structured · review & resolve highlighted cells' : caption}
        </span>
      </p>
    </div>
  );
}
