import { MessageLine } from '@clinic-os/ui';
import type { AutopayKeysState } from '../../lib/admin-api';
import { KEYS_PROBLEM } from './words';

/** Says so when the payment company refuses the saved keys, or gives no answer. */
export function KeysProblem({ state }: { state: AutopayKeysState | undefined }) {
  const problem = state && KEYS_PROBLEM[state];
  if (!problem) return null;
  return (
    <MessageLine tone={state === 'refused' ? 'danger' : 'warn'} lead={problem.lead}>
      {problem.next}
    </MessageLine>
  );
}
