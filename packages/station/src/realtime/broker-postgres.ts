import { sql, type Tx } from '@clinic-os/db/client';
import { EventTypeSchema } from '@clinic-os/schemas';
import {
  assertClinicId,
  createAsyncEventQueue,
  normalizeEventInput,
  RealtimeError,
  type RealtimeBroker,
  type RealtimeEventInput,
  type RealtimeMessage,
  type RealtimeSubscription,
  type SubscribeOptions,
} from './broker';

export interface OutboxRealtimeRow {
  id: string;
  clinicId: string;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface PostgresRealtimeStore {
  insertEvent(clinicId: string, event: OutboxRealtimeRow): Promise<void>;
  listSince(clinicId: string, sinceIso: string, limit: number): Promise<OutboxRealtimeRow[]>;
}

export interface PostgresRealtimeOptions {
  store: PostgresRealtimeStore;
  /** Poll interval in ms (default 500ms -> <1s delivery target). */
  pollIntervalMs?: number;
  /** Lookback window in ms on live polls to catch concurrent commits (default 2000ms). */
  lookbackMs?: number;
  /** Max rows fetched per poll (default 100). */
  batchSize?: number;
  /** Max polls per subscription before closing cleanly (useful under Workers subrequest limits). */
  maxPolls?: number;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatCursor(occurredAt: string, id: string): string {
  return `${occurredAt}|${id}`;
}

function parseCursor(lastEventId: string | null | undefined): { ms: number; id: string } | null {
  if (!lastEventId) return null;
  const sep = lastEventId.indexOf('|');
  if (sep <= 0) return null;
  const iso = lastEventId.slice(0, sep);
  const id = lastEventId.slice(sep + 1);
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || !UUID_RE.test(id)) return null;
  return { ms, id };
}

/**
 * Creates a `PostgresRealtimeStore` backed by the existing RLS-protected `event_outbox` table
 * (D-031 fallback: zero extra migrations). `runClinicTx` must wrap `withClinic` so
 * `app.clinic_id` is set and clinic isolation is enforced by Postgres RLS.
 */
export function createDbOutboxStore(
  runClinicTx: <T>(clinicId: string, fn: (tx: Tx) => Promise<T>) => Promise<T>,
): PostgresRealtimeStore {
  return {
    async insertEvent(clinicId: string, event: OutboxRealtimeRow): Promise<void> {
      const parsedType = EventTypeSchema.safeParse(event.type);
      if (!parsedType.success) {
        throw new RealtimeError(
          'Postgres outbox fallback supports encounter.created, rx.approved, or invoice.paid',
        );
      }
      await runClinicTx(clinicId, async (tx) => {
        await tx.execute(sql`
          INSERT INTO event_outbox (id, clinic_id, type, idempotency_key, payload, version, occurred_at)
          VALUES (${event.id}::uuid, ${clinicId}::uuid, ${parsedType.data}, ${event.id},
                  ${JSON.stringify(event.payload)}::text::jsonb, 1, ${event.occurredAt}::timestamptz)
          ON CONFLICT (clinic_id, idempotency_key) DO NOTHING
        `);
      });
    },

    async listSince(
      clinicId: string,
      sinceIso: string,
      limit: number,
    ): Promise<OutboxRealtimeRow[]> {
      return runClinicTx(clinicId, async (tx) => {
        const rows = await tx.execute<{
          id: string;
          clinic_id: string;
          type: string;
          payload: unknown;
          occurred_at: Date | string;
        }>(sql`
          SELECT id, clinic_id, type, payload, occurred_at
            FROM event_outbox
           WHERE clinic_id = ${clinicId}::uuid
             AND occurred_at >= ${sinceIso}::timestamptz
           ORDER BY occurred_at ASC, id ASC
           LIMIT ${limit}
        `);
        return rows.map((r) => ({
          id: String(r.id),
          clinicId: String(r.clinic_id),
          type: String(r.type),
          payload:
            r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload)
              ? (r.payload as Record<string, unknown>)
              : {},
          occurredAt: new Date(r.occurred_at).toISOString(),
        }));
      });
    },
  };
}

/**
 * D-031 Postgres-polled SSE fallback over `event_outbox` when neither Durable Objects nor
 * Upstash Redis is configured.
 */
export function createPostgresRealtime(options: PostgresRealtimeOptions): RealtimeBroker {
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  const lookbackMs = options.lookbackMs ?? 2_000;
  const batchSize = options.batchSize ?? 100;
  const maxPolls = options.maxPolls ?? Number.POSITIVE_INFINITY;
  const now = options.now ?? (() => Date.now());
  let lastPublishMs = 0;

  return {
    kind: 'postgres',

    async publish(clinicId: string, event: RealtimeEventInput): Promise<RealtimeMessage> {
      assertClinicId(clinicId);
      const occurredAt =
        event.occurredAt ??
        (() => {
          const ts = Math.max(now(), lastPublishMs + 1);
          lastPublishMs = ts;
          return new Date(ts).toISOString();
        })();
      const norm = normalizeEventInput({ ...event, occurredAt });
      await options.store.insertEvent(clinicId, {
        id: norm.eventId,
        clinicId,
        type: norm.type,
        payload: norm.payload,
        occurredAt: norm.occurredAt,
      });
      return {
        id: formatCursor(norm.occurredAt, norm.eventId),
        clinicId,
        eventId: norm.eventId,
        type: norm.type,
        payload: norm.payload,
        occurredAt: norm.occurredAt,
      };
    },

    subscribe(clinicId: string, subOptions: SubscribeOptions = {}): Promise<RealtimeSubscription> {
      assertClinicId(clinicId);
      const parsedCursor = parseCursor(subOptions.lastEventId);
      let cursorMs = parsedCursor ? parsedCursor.ms : now();
      let cursorId = parsedCursor ? parsedCursor.id : '';
      const floorMs = cursorMs;
      let isFirstPoll = true;

      const seenIds = new Set<string>();
      const seenOrder: string[] = [];
      if (parsedCursor) {
        seenIds.add(parsedCursor.id);
        seenOrder.push(parsedCursor.id);
      }

      const remember = (id: string): void => {
        if (seenIds.has(id)) return;
        seenIds.add(id);
        seenOrder.push(id);
        if (seenOrder.length > 500) {
          const evicted = seenOrder.shift();
          if (evicted) seenIds.delete(evicted);
        }
      };

      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      let polls = 0;

      const queue = createAsyncEventQueue(() => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
      }, subOptions.signal);

      async function pollOnce(): Promise<void> {
        if (stopped || subOptions.signal?.aborted) return;
        polls += 1;
        try {
          const queryFromMs =
            isFirstPoll && parsedCursor ? cursorMs : Math.max(floorMs, cursorMs - lookbackMs);
          const rows = await options.store.listSince(
            clinicId,
            new Date(queryFromMs).toISOString(),
            batchSize,
          );
          if (stopped) return;
          for (const row of rows) {
            const rowMs = Date.parse(row.occurredAt);
            if (seenIds.has(row.id)) continue;
            if (rowMs < floorMs) continue;
            if (isFirstPoll && parsedCursor) {
              if (rowMs < cursorMs || (rowMs === cursorMs && row.id <= cursorId)) {
                continue;
              }
            }
            remember(row.id);
            if (rowMs > cursorMs || (rowMs === cursorMs && row.id > cursorId)) {
              cursorMs = rowMs;
              cursorId = row.id;
            }
            queue.push({
              id: formatCursor(row.occurredAt, row.id),
              clinicId: row.clinicId,
              eventId: row.id,
              type: row.type,
              payload: row.payload,
              occurredAt: row.occurredAt,
            });
          }
          isFirstPoll = false;
        } catch {
          // Tolerate transient poll errors until next poll or client disconnect.
        }
        if (stopped || polls >= maxPolls) {
          queue.close();
          return;
        }
        timer = setTimeout(() => {
          void pollOnce();
        }, pollIntervalMs);
      }

      if (!subOptions.signal?.aborted) {
        if (parsedCursor) {
          void pollOnce();
        } else {
          timer = setTimeout(() => {
            void pollOnce();
          }, pollIntervalMs);
        }
      }

      return Promise.resolve(queue.subscription);
    },
  };
}
