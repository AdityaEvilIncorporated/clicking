import type { Tx } from '@clinic-os/db/client';
import {
  OutboxEventSchema,
  type DockManifest,
  type EventType,
  type OutboxEvent,
} from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';
import type { Sql } from 'postgres';

/*
 * Port 1: the transactional event bus (event_outbox). The only way docks talk to each other
 * besides capabilities (AGENTS A1.1).
 *
 * Publish: the producer inserts the event in the SAME transaction as its own change (as clinic_app,
 * inside withClinic), so an event exists if and only if the change committed. A retry with the
 * same idempotency_key is a no-op.
 *
 * Dispatch: a worker connected as clinic_outbox (migration 0006, no BYPASSRLS, no other tables)
 * claims due rows with FOR UPDATE SKIP LOCKED, hands each event to the consumer docks that are
 * enabled for its clinic, and marks it published. Failures back off exponentially. Delivery is
 * at-least-once: consumers must dedupe on `idempotency_key`.
 */

type NewEvent = Omit<OutboxEvent, 'id' | 'occurred_at'> & { id?: string; occurred_at?: string };

/**
 * Inserts a typed event in the caller's transaction. Validates the payload strictly (ids only,
 * no PII fields) and refuses to publish for a clinic other than the event's own.
 * Returns true if inserted, false if this idempotency_key was already published.
 */
export async function publish(tx: Tx, event: NewEvent): Promise<boolean> {
  const parsed = OutboxEventSchema.parse({
    id: event.id ?? crypto.randomUUID(),
    occurred_at: event.occurred_at ?? new Date().toISOString(),
    ...event,
  });
  const rows = await tx.execute<{ id: string }>(sql`
    INSERT INTO event_outbox (id, clinic_id, type, idempotency_key, payload, version, occurred_at)
    VALUES (${parsed.id}::uuid, ${parsed.clinic_id}::uuid, ${parsed.type}, ${parsed.idempotency_key},
            ${JSON.stringify(parsed.payload)}::jsonb, ${parsed.version}, ${parsed.occurred_at}::timestamptz)
    ON CONFLICT (clinic_id, idempotency_key) DO NOTHING
    RETURNING id`);
  return rows.length === 1;
}

/** One consumer: dock `dockId` handles events of `type`. */
export type EventHandler<T extends EventType = EventType> = (
  event: Extract<OutboxEvent, { type: T }>,
) => Promise<void>;

/** What a dock exports to consume events. Every key must be in manifest.events.consumes. */
export type DockSubscriptions = { [T in EventType]?: EventHandler<T> };

export interface Subscriber {
  dockId: string;
  type: EventType;
  handler: EventHandler;
}

/** Turns dock subscriptions into a flat list, checking them against each manifest. */
export function collectSubscribers(
  docks: readonly { manifest: DockManifest; subscriptions?: DockSubscriptions }[],
): Subscriber[] {
  const out: Subscriber[] = [];
  for (const { manifest, subscriptions } of docks) {
    for (const [type, handler] of Object.entries(subscriptions ?? {})) {
      if (!handler) continue;
      if (!manifest.events.consumes.includes(type as EventType)) {
        throw new Error(
          `dock ${manifest.id} handles ${type} but doesn't list it in events.consumes`,
        );
      }
      out.push({ dockId: manifest.id, type: type as EventType, handler: handler as EventHandler });
    }
  }
  return out;
}

export interface DispatcherOptions {
  /** postgres.js client connected as clinic_outbox (never clinic_app or the owner). */
  sql: Sql;
  subscribers: readonly Subscriber[];
  batchSize?: number;
  /** After this many failed attempts the row stays unpublished and is no longer picked (dead). */
  maxAttempts?: number;
  /** Backoff in seconds for the n-th failure (default 2^n, capped at 1 hour). */
  backoffSeconds?: (attempts: number) => number;
}

export interface DispatchResult {
  claimed: number;
  published: number;
  failed: number;
}

interface ClaimedRow {
  id: string;
  clinic_id: string;
  type: EventType;
  idempotency_key: string;
  payload: unknown;
  version: number;
  occurred_at: Date | string;
  attempts: number;
}

/** Error text stored in last_error: the error's class and code only, never its message (no PII). */
function errorTag(err: unknown): string {
  const e = err as { name?: unknown; code?: unknown };
  const name = typeof e?.name === 'string' ? e.name : 'Error';
  const code = typeof e?.code === 'string' ? `:${e.code}` : '';
  return `${name}${code}`.slice(0, 200);
}

export function createOutboxDispatcher(opts: DispatcherOptions) {
  const batchSize = opts.batchSize ?? 50;
  const maxAttempts = opts.maxAttempts ?? 10;
  const backoff = opts.backoffSeconds ?? ((n: number) => Math.min(2 ** n, 3600));

  /** Claims and delivers one batch. Safe to run from several workers at once (SKIP LOCKED). */
  async function runOnce(): Promise<DispatchResult> {
    const result: DispatchResult = { claimed: 0, published: 0, failed: 0 };
    await opts.sql.begin(async (q) => {
      const rows = await q<ClaimedRow[]>`
        SELECT id, clinic_id, type, idempotency_key, payload, version, occurred_at, attempts
          FROM event_outbox
         WHERE published_at IS NULL AND next_attempt_at <= now() AND attempts < ${maxAttempts}
         ORDER BY next_attempt_at, occurred_at
         LIMIT ${batchSize}
         FOR UPDATE SKIP LOCKED`;
      result.claimed = rows.length;
      for (const row of rows) {
        try {
          // A savepoint per row: one bad row can't abort the batch's transaction.
          await q.savepoint(async (sp) => {
            const event = OutboxEventSchema.parse({
              id: row.id,
              clinic_id: row.clinic_id,
              type: row.type,
              idempotency_key: row.idempotency_key,
              payload: row.payload,
              version: row.version,
              occurred_at: new Date(row.occurred_at).toISOString(),
            });
            for (const sub of opts.subscribers.filter((s) => s.type === event.type)) {
              const [on] = await sp<{ v: boolean }[]>`
                SELECT app.outbox_has_dock(${event.clinic_id}::uuid, ${sub.dockId}) AS v`;
              if (on?.v) await sub.handler(event);
            }
            await sp`UPDATE event_outbox SET published_at = now(), last_error = NULL WHERE id = ${row.id}`;
          });
          result.published += 1;
        } catch (err) {
          const attempts = row.attempts + 1;
          await q`
            UPDATE event_outbox
               SET attempts = ${attempts}, last_error = ${errorTag(err)},
                   next_attempt_at = now() + make_interval(secs => ${backoff(attempts)})
             WHERE id = ${row.id}`;
          result.failed += 1;
        }
      }
    });
    return result;
  }

  return { runOnce };
}
