import { useEffect, useId, useRef, type ReactNode } from 'react';
import { cn } from '../utils/cn';

export interface DialogProps {
  open: boolean;
  title: string;
  /** Escape, or the person's way out. */
  onClose: () => void;
  children: ReactNode;
  /** One FilledButton and word actions. */
  actions: ReactNode;
  className?: string;
}

/** The browser's own modal dialog: it keeps focus inside and returns it on close. */
export function Dialog({ open, title, onClose, children, actions, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // The browser can close it by itself (a second Escape): keep the owner's state in step.
      onClose={() => {
        if (open) onClose();
      }}
      className={cn(
        'soma-dialog w-[min(26rem,calc(100vw-2rem))] rounded-soma bg-white p-6 font-soma text-soma-md text-soma-ink backdrop:bg-soma-ink/40',
        className,
      )}
    >
      {open && (
        <div className="flex flex-col gap-3">
          <h2 id={titleId} className="text-soma-h2 font-semibold">
            {title}
          </h2>
          <div>{children}</div>
          <div className="flex flex-wrap items-center justify-end gap-6">{actions}</div>
        </div>
      )}
    </dialog>
  );
}
