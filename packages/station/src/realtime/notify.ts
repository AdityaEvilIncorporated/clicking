import type { RealtimeBroker, RealtimeEventInput } from './broker';
import { createMemoryRealtime } from './broker-memory';
import { createRealtimeBroker, selectRealtimeKind, type RealtimeSelectionEnv } from './select';

let processBroker: RealtimeBroker | undefined;

/**
 * The clinic event channel for code that only has the Worker bindings, such as docks (T-110).
 * Everyone who asks with the same bindings gets the same channel, so one dock's event reaches
 * another dock's open screens. Without a realtime binding (tests, plain Node) it is one in-memory
 * channel for the whole process; the Postgres fallback needs a store, so it isn't available here.
 */
export function realtimeFromEnv(env: RealtimeSelectionEnv | undefined): RealtimeBroker {
  const kind = selectRealtimeKind(env ?? {}, false);
  if (kind === 'memory' || kind === 'postgres') return (processBroker ??= createMemoryRealtime());
  return createRealtimeBroker({ env: env ?? {}, maxPolls: 20 });
}

/**
 * Tells a clinic's open screens that something changed. Call it after the commit. It never throws:
 * a failed live update must not turn saved work into an error. Payloads carry ids only.
 */
export async function notifyClinic(
  env: RealtimeSelectionEnv | undefined,
  clinicId: string,
  event: RealtimeEventInput,
  broker?: RealtimeBroker,
): Promise<void> {
  try {
    await (broker ?? realtimeFromEnv(env)).publish(clinicId, event);
  } catch {
    // Screens catch up on their next refresh.
  }
}
