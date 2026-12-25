import { CopyText, SetupList, type SetupLine } from '../../components/SetupList';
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
  const account = setup.environment === 'live' ? 'live' : 'test';

  const lines: SetupLine<AutopaySetupStep>[] = [
    {
      title: 'Account keys saved',
      done: keysState === 'ok' && ['test', 'live_off', 'live'].includes(connection),
      note: keysNote(props),
    },
    {
      title: `Webhook address entered at Cashfree, in the ${account} account`,
      done: setup.webhook,
      step: 'webhook',
      locked: !setup.environment,
      more: <CopyText text={setup.webhook_url} label="the webhook address" />,
    },
    {
      title: `UPI Autopay switched on by Cashfree, in the ${account} account`,
      done: setup.upi,
      step: 'upi',
      locked: !setup.environment,
    },
    {
      title: 'Charges above ₹15,000 switched on by Cashfree',
      done: setup.upi_high,
      step: 'upi_high',
      locked: !setup.environment,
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

  return <SetupList label="Autopay set-up" lines={lines} busy={busy} onTick={onTick} />;
}

/** Steps that should be done before real money, in words. */
export function missingSteps(setup: AutopaySetup): string[] {
  return [
    setup.webhook ? null : 'the webhook address',
    setup.upi ? null : 'UPI Autopay at Cashfree',
    setup.tried ? null : 'the test with test keys',
  ].filter((x) => x !== null);
}
