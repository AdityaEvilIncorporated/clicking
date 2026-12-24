import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

export type MessageTone = 'info' | 'warn' | 'danger';

const TONES: Record<MessageTone, string> = {
  info: 'bg-soma-wash text-soma-ink',
  warn: 'bg-soma-amber-bg text-soma-amber',
  danger: 'bg-white text-soma-red',
};

export interface MessageLineProps {
  tone?: MessageTone;
  /** A short first sentence, in bold, so the colour is never the only sign. */
  lead: string;
  children?: ReactNode;
  className?: string;
}

export function MessageLine({ tone = 'info', lead, children, className }: MessageLineProps) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('soma-in px-4 py-3 font-soma text-soma-md', TONES[tone], className)}
    >
      <strong className="font-semibold">{lead}</strong> {children}
    </div>
  );
}

export interface OfflineMessageProps {
  offline: boolean;
  /**
   * docs/DESIGN.md "Words": set only if this screen really keeps the change and sends it later,
   * with a test that proves it.
   */
  keepsChanges?: boolean;
  className?: string;
}

export function OfflineMessage({ offline, keepsChanges = false, className }: OfflineMessageProps) {
  if (!offline) return null;
  return (
    <MessageLine tone="warn" lead="No internet." {...(className ? { className } : {})}>
      {keepsChanges
        ? 'Keep working. Your changes are saved on this computer.'
        : "You can read this page. Changes can't be saved until it is back."}
    </MessageLine>
  );
}
