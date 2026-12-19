import { CheckCircle2, Loader2, Printer } from 'lucide-react';
import { cn } from '../utils/cn';

export type ApproveButtonState = 'blocked' | 'ready' | 'saving' | 'approved';

export interface ApproveActionButtonProps {
  state: ApproveButtonState;
  onApprove?: () => void;
  readyLabel?: string;
  savingLabel?: string;
  approvedLabel?: string;
  blockedReason?: string;
  className?: string;
}

export function ApproveActionButton({
  state,
  onApprove,
  readyLabel = 'Approve, Print & Send',
  savingLabel = 'Approving…',
  approvedLabel = 'Approved',
  blockedReason,
  className,
}: ApproveActionButtonProps) {
  const isDisabled = state === 'blocked' || state === 'saving';
  const isApproved = state === 'approved';

  return (
    <div className="inline-flex items-center gap-gutter-md">
      {state === 'blocked' && blockedReason && (
        <span className="font-label text-label-sm text-safety-red" role="status">
          {blockedReason}
        </span>
      )}
      <button
        type="button"
        disabled={isDisabled}
        aria-busy={state === 'saving'}
        data-state={state}
        onClick={() => {
          if (state === 'ready') {
            onApprove?.();
          }
        }}
        className={cn(
          'min-h-[40px] px-gutter-lg rounded-lg font-label text-label-sm inline-flex items-center justify-center gap-gutter-sm',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-teal focus-visible:ring-offset-2',
          state === 'blocked' &&
            'bg-light-surface-container-high text-light-outline cursor-not-allowed transition-colors duration-state-change ease-state-change',
          state === 'ready' &&
            'bg-clinical-teal hover:bg-clinical-teal-hover text-light-on-primary transition-all duration-state-change ease-state-change active:scale-[0.98]',
          state === 'saving' &&
            'bg-clinical-teal text-light-on-primary cursor-wait transition-all duration-state-change ease-state-change',
          isApproved &&
            'bg-safety-green text-on-safety-green transition-all duration-feedback ease-feedback',
          className,
        )}
      >
        {state === 'saving' && (
          <Loader2
            className="w-[18px] h-[18px] animate-spin motion-reduce:animate-none shrink-0"
            aria-hidden="true"
          />
        )}
        {isApproved && (
          <CheckCircle2 className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
        )}
        {(state === 'ready' || state === 'blocked') && (
          <Printer className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
        )}
        <span>
          {state === 'saving'
            ? savingLabel
            : isApproved
              ? approvedLabel
              : readyLabel}
        </span>
      </button>
    </div>
  );
}
