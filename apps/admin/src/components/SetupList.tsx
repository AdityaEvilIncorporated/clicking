import { useState, type ReactNode } from 'react';
import { WordAction } from '@clinic-os/ui';

/** Text to copy into another company's page, with its Copy action. */
export function CopyText({
  text,
  label,
  field,
}: {
  text: string;
  label: string;
  /** The field at the other company that it belongs in. */
  field?: string;
}) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  };
  return (
    <span className="flex flex-wrap items-center gap-x-6">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {field && (
          <span lang="en" className="text-soma-muted">
            {field}:{' '}
          </span>
        )}
        {text}
      </span>
      <WordAction aria-label={`Copy ${label}`} onClick={() => void copy()}>
        Copy
      </WordAction>
      <span role="status">
        {copied === 'yes' && 'Copied.'}
        {copied === 'no' && 'Select the text and copy it.'}
      </span>
    </span>
  );
}

export interface SetupLine<Step extends string> {
  title: string;
  done: boolean;
  note?: string;
  /** A step at the other company, ticked by hand. */
  step?: Step;
  /** The tick has to wait. The note says for what. */
  locked?: boolean;
  more?: ReactNode;
}

/** What must be done, in order, before something is switched on. */
export function SetupList<Step extends string>({
  label,
  lines,
  busy,
  onTick,
}: {
  label: string;
  lines: readonly SetupLine<Step>[];
  busy: boolean;
  onTick: (step: Step, done: boolean) => void;
}) {
  return (
    <ol aria-label={label} className="flex flex-col">
      {lines.map(({ title, done, note, step, locked = false, more }, i) => (
        <li
          key={title}
          className="flex flex-wrap items-baseline gap-x-6 border-b border-soma-row py-2 md:flex-nowrap"
        >
          <span
            className={`w-20 shrink-0 ${done ? 'font-semibold' : 'font-semibold text-soma-amber'}`}
          >
            {done ? 'Done' : 'Not done'}
          </span>
          <span className="min-w-0 flex-[1_1_240px]">
            {i + 1}. {title}
            {more}
            {(note || step) && (
              <span className="block text-soma-sm text-soma-muted">
                {[note, step && 'Soma can’t check this, so you tick it.'].filter(Boolean).join(' ')}
              </span>
            )}
          </span>
          {step && (
            <WordAction
              aria-label={`${done ? 'Not done yet' : 'Mark as done'}: ${title}`}
              disabled={busy || locked}
              onClick={() => onTick(step, !done)}
            >
              {done ? 'Not done yet' : 'Mark as done'}
            </WordAction>
          )}
        </li>
      ))}
    </ol>
  );
}
