import { cn } from '@clinic-os/ui';
import { useEffect, useRef, type ReactNode } from 'react';

export interface PanelProps {
  id: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}

/**
 * Something opened from a word: a pale area in the page, right after the word that opened it.
 * Escape closes it and gives the keyboard back to that word.
 */
export function Panel({ id, label, onClose, children, className }: PanelProps) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const opener = document.querySelector(`[aria-controls="${id}"]`);
    const onKeyDown = (e: KeyboardEvent) => {
      // Something smaller inside, such as a list of suggestions, closes first.
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      close.current();
      if (opener instanceof HTMLElement) opener.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [id]);
  return (
    <section
      id={id}
      aria-label={label}
      className={cn('soma-in bg-soma-wash px-6 py-3 print:hidden', className)}
    >
      {children}
    </section>
  );
}
