import { useState, type ReactNode } from 'react';
import { WordAction } from '@clinic-os/ui';
import type {
  AutopayConnection,
  AutopayKeysState,
  AutopaySetup,
  AutopaySetupStep,
} from '../../lib/admin-api';

export interface AutopaySetupListProps {
  connection: AutopayConnection;
  keysState: AutopayKeysState;
  setup: AutopaySetup;
  busy: boolean;
  onTick: (step: AutopaySetupStep, done: boolean) => void;
}

interface Line {
  title: string;
  done: boolean;
  note?: string;
  /** A step at the payment company, ticked by hand. */
  step?: AutopaySetupStep;
  more?: ReactNode;
}

function keysNote({ connection, keysState, setup }: AutopaySetupListProps): string {
  if (connection === 'problem') return 'The saved keys can’t be read. Save them again.';
  if (connection === 'test_with_real') return 'Soma holds real data, so it needs the live keys.';
  if (!setup.environment) return 'Enter them under AI and connections, Autopay.';
  if (keysState === 'refused') return 'Cashfree refuses them. Save new ones.';
  if (keysState === 'unreachable') return 'Saved, but Cashfree can’t be reached to check them.';
  if (keysState === null) return 'Saved, and not checked yet.';
  return setup.environment === 'live'
    ? 'Live keys. Cashfree accepts them.'
    : 'Test keys. Cashfree accepts them. Save the live keys when the test has worked.';
}

/** What must be done, in order, before autopay takes real money (T-132). */
export function AutopaySetupList(props: AutopaySetupListProps) {
  const { connection, keysState, setup, busy, onTick } = props;
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const account = setup.environment === 'live' ? 'live' : 'test';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(setup.webhook_url);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  };

  const lines: Line[] = [
    {
      title: 'Account keys saved',
      done: keysState === 'ok' && ['test', 'live_off', 'live'].includes(connection),
      note: keysNote(props),
    },
    {
      title: `Webhook address entered at Cashfree, in the ${account} account`,
      done: setup.webhook,
      step: 'webhook',
      more: (
        <span className="flex flex-wrap items-center gap-x-6">
          <span className="min-w-0 break-all">{setup.webhook_url}</span>
          <WordAction onClick={() => void copy()}>Copy</WordAction>
          <span role="status">
            {copied === 'yes' && 'Copied.'}
            {copied === 'no' && 'Select the address and copy it.'}
          </span>
        </span>
      ),
    },
    {
      title: `UPI Autopay switched on by Cashfree, in the ${account} account`,
      done: setup.upi,
      step: 'upi',
    },
    {
      title: 'Charges above ₹15,000 switched on by Cashfree',
      done: setup.upi_high,
      step: 'upi_high',
      note: 'Only needed for such charges.',
    },
    {
      title: 'Tried with test keys',
      done: setup.tried !== null,
      note:
        setup.tried === 'seen'
          ? 'Soma saw a test charge go through.'
          : 'One approval, one charge, one failed charge and one stop.',
      ...(setup.tried === 'seen' ? {} : { step: 'tried' as const }),
    },
    {
      title: 'Real money on',
      done: connection === 'live',
      ...(connection === 'live' ? {} : { note: 'The last step. It needs the live keys.' }),
    },
  ];

  return (
    <ol aria-label="Autopay set-up" className="flex flex-col">
      {lines.map(({ title, done, note, step, more }, i) => (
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
              disabled={busy || (step !== 'tried' && !setup.environment)}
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

/** Steps that should be done before real money, in words. */
export function missingSteps(setup: AutopaySetup): string[] {
  return [
    setup.webhook ? null : 'the webhook address',
    setup.upi ? null : 'UPI Autopay at Cashfree',
    setup.tried ? null : 'the test with test keys',
  ].filter((x) => x !== null);
}
