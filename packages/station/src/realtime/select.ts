import { RealtimeError, type RealtimeBroker, type RealtimeProviderKind } from './broker';
import { createMemoryRealtime } from './broker-memory';
import { createPostgresRealtime, type PostgresRealtimeStore } from './broker-postgres';
import { createUpstashRealtime } from './broker-upstash';
import { createDurableObjectRealtime, type DurableObjectNamespaceLike } from './durable-object';
import { createUpstashRedisFromEnv, type FetchLike } from './upstash';

export interface RealtimeSelectionEnv {
  /** Optional explicit override (`durable-object`, `upstash`, `postgres`, `memory`). */
  REALTIME_PROVIDER?: string;
  /** Cloudflare Workers Durable Object binding (`ClinicRealtimeHub`). */
  REALTIME_HUB?: DurableObjectNamespaceLike;
  /** Upstash Redis REST credentials (optional, D-031). */
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
}

export interface CreateRealtimeBrokerOptions {
  env: RealtimeSelectionEnv;
  /** Required when selecting or falling back to `postgres` (D-031). */
  postgresStore?: PostgresRealtimeStore;
  /** Optional fetch implementation for Upstash REST. */
  fetch?: FetchLike;
  /** Max polls per SSE response in Workers (`upstash` / `postgres`). */
  maxPolls?: number;
}

const VALID_KINDS = new Set<RealtimeProviderKind>([
  'durable-object',
  'upstash',
  'postgres',
  'memory',
]);

/**
 * Picks the realtime backend according to D-022 (Durable Objects winner on Workers) and D-031
 * (Upstash if configured, else Postgres `event_outbox` polling fallback, else in-memory).
 */
export function selectRealtimeKind(
  env: RealtimeSelectionEnv,
  hasPostgres: boolean,
): RealtimeProviderKind {
  if (env.REALTIME_PROVIDER) {
    if (!VALID_KINDS.has(env.REALTIME_PROVIDER as RealtimeProviderKind)) {
      throw new RealtimeError(
        'REALTIME_PROVIDER must be durable-object, upstash, postgres, or memory',
      );
    }
    return env.REALTIME_PROVIDER as RealtimeProviderKind;
  }
  if (env.REALTIME_HUB) return 'durable-object';
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) return 'upstash';
  if (hasPostgres) return 'postgres';
  return 'memory';
}

export function createRealtimeBroker(options: CreateRealtimeBrokerOptions): RealtimeBroker {
  const kind = selectRealtimeKind(options.env, Boolean(options.postgresStore));
  switch (kind) {
    case 'durable-object': {
      if (!options.env.REALTIME_HUB) {
        throw new RealtimeError('REALTIME_HUB binding is required for durable-object realtime');
      }
      return createDurableObjectRealtime(options.env.REALTIME_HUB);
    }
    case 'upstash': {
      const redis = createUpstashRedisFromEnv(options.env, options.fetch);
      return createUpstashRealtime({
        redis,
        ...(options.maxPolls !== undefined ? { maxPolls: options.maxPolls } : {}),
      });
    }
    case 'postgres': {
      if (!options.postgresStore) {
        throw new RealtimeError('postgresStore is required for postgres realtime fallback');
      }
      return createPostgresRealtime({
        store: options.postgresStore,
        ...(options.maxPolls !== undefined ? { maxPolls: options.maxPolls } : {}),
      });
    }
    case 'memory':
      return createMemoryRealtime();
  }
}
