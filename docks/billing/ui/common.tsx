import { MessageLine, WordAction } from '@clinic-os/ui';
import { formatInrFromPaise } from '../api/schemas';

/** "24 Dec", from a yyyy-mm-dd day. */
export function shortDay(iso: string): string {
  const [y, m, d] = iso.split('-').map((p) => Number.parseInt(p, 10));
  if (!y || !m || !d) return iso;
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** A label and its amount on one line. */
export function Line({
  label,
  paise,
  testId,
  strong = false,
}: {
  label: string;
  paise: number;
  testId?: string;
  strong?: boolean;
}) {
  return (
    <div
      className={`flex justify-between gap-3 py-1 tabular-nums ${strong ? 'text-soma-h2 font-semibold' : ''}`}
    >
      <span>{label}</span>
      <span {...(testId ? { 'data-testid': testId } : {})}>{formatInrFromPaise(paise)}</span>
    </div>
  );
}

export function ErrorLine({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 print:hidden">
      <MessageLine tone="danger" lead={message} className="min-w-0 flex-1" />
      <WordAction aria-label="Dismiss error" onClick={onDismiss}>
        Dismiss
      </WordAction>
    </div>
  );
}
