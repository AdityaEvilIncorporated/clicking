import {
  ClinicRealtimeHubCore,
  type DurableObjectNamespaceLike,
  type SqlStorageLike,
} from './durable-object';

/**
 * The Durable Object hub inside one Node process (T-118): the same code, one hub per clinic, for
 * an API that runs on a single server. Events wait in memory only, so no clinic data reaches the
 * disk. After a restart every returning browser gets `realtime.resync` and loads its screen again.
 */
export function createLocalHubNamespace(options: {
  /** Opens an empty in-memory SQLite store for one clinic. */
  openStore: () => SqlStorageLike;
  now?: () => number;
}): DurableObjectNamespaceLike {
  const hubs = new Map<string, ClinicRealtimeHubCore>();
  // Milliseconds: always above the numbers of the previous run, which had fewer events than that.
  const firstSeq = (options.now ?? Date.now)();
  return {
    idFromName: (name) => name,
    get(id) {
      const clinicId = id.toString();
      let hub = hubs.get(clinicId);
      if (!hub) {
        hub = new ClinicRealtimeHubCore({ sql: options.openStore(), firstSeq });
        hubs.set(clinicId, hub);
      }
      return hub;
    },
  };
}
