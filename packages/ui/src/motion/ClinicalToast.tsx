import { CheckCheck, X } from 'lucide-react';
import { cn } from '../utils/cn';

export interface ClinicalToastProps {
  visible: boolean;
  message?: string;
  /** 'fixed' anchors bottom-left for app screens; 'inline' renders inside preview cards. */
  position?: 'fixed' | 'inline';
  onDismiss?: () => void;
  className?: string;
}

export function ClinicalToast({
  visible,
  message = 'Printed & sent on WhatsApp · Next patient loaded',
  position = 'fixed',
  onDismiss,
  className,
}: ClinicalToastProps) {
  if (!visible) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'anim-toast-enter bg-obsidian text-dark-on-surface px-gutter-md py-gutter-sm rounded-lg inline-flex items-center gap-gutter-sm shadow-card',
        position === 'fixed' && 'fixed bottom-6 left-6 z-50',
        className,
      )}
    >
      <CheckCheck className="w-4 h-4 text-dark-primary shrink-0" aria-hidden="true" />
      <span className="font-body text-body-sm">{message}</span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="ml-gutter-xs p-0.5 rounded text-dark-outline hover:text-dark-on-surface transition-colors duration-state-change ease-state-change"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
