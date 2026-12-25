import type { Tx } from '@clinic-os/db/client';
import { sql } from 'drizzle-orm';
import type { SendOutcome } from '../integrations/whatsapp';
import type { Delivery, DeliveryState } from './delivery';
import type { MessageDetails, MessageKind, MessageLanguage } from './templates';

/*
 * The calls into the patient database (migration 0023). They run inside the caller's transaction;
 * the database decides whether a message may go.
 */

/** Why no message was added; `ok` when it was. */
export type AddOutcome =
  'ok' | 'already' | 'unknown' | 'off' | 'no_consent' | 'opted_out' | 'limit_reached';

export interface NewMessage {
  kind: Exclude<MessageKind, 'appointment_reminder'>;
  entityId: string;
  patientId: string;
  language: MessageLanguage;
  details?: MessageDetails;
  /** The same key is sent once. */
  key: string;
}

export async function addMessage(
  tx: Tx,
  m: NewMessage,
): Promise<{ outcome: AddOutcome; messageId: string | null; clinicName: string | null }> {
  const [row] = await tx.execute<{
    outcome: AddOutcome;
    message_id: string | null;
    clinic_name: string | null;
  }>(sql`
    SELECT outcome, message_id, clinic_name
      FROM app.whatsapp_add(${m.kind}, ${m.entityId}::uuid, ${m.patientId}::uuid, ${m.language},
                            ${JSON.stringify(m.details ?? {})}::text::jsonb, ${m.key})`);
  if (!row) throw new Error('app.whatsapp_add returned no row');
  return { outcome: row.outcome, messageId: row.message_id, clinicName: row.clinic_name };
}

export async function finishMessage(
  tx: Pick<Tx, 'execute'>,
  messageId: string,
  outcome: SendOutcome,
): Promise<void> {
  await tx.execute(sql`
    SELECT app.whatsapp_finish(${messageId}::uuid, ${outcome.ok ? outcome.messageId : null},
                               ${outcome.ok ? null : outcome.reason},
                               ${outcome.ok ? false : outcome.retry})`);
}

export interface EntityDelivery extends Delivery {
  details: MessageDetails;
}

/** The newest message about each entity, for the signed-in clinic. */
export async function latestDeliveries(
  tx: Tx,
  kind: MessageKind,
  entityIds: readonly string[],
): Promise<Map<string, EntityDelivery>> {
  if (entityIds.length === 0) return new Map();
  const rows = await tx.execute<{
    entity_id: string;
    status: string;
    reason: string | null;
    details: MessageDetails;
  }>(sql`
    SELECT DISTINCT ON (entity_id) entity_id, status, reason, details
      FROM whatsapp_messages
     WHERE kind = ${kind}
       AND entity_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(entityIds)}::text::jsonb)::uuid)
     ORDER BY entity_id, created_at DESC, id DESC`);
  return new Map(
    [...rows].map((r) => [
      r.entity_id,
      {
        state: (r.status === 'sending' ? 'waiting' : r.status) as DeliveryState,
        reason: r.reason,
        details: r.details,
      },
    ]),
  );
}
