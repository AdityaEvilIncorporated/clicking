import { z } from 'zod';
import { TimestampSchema, UuidSchema } from './common';

/*
 * Typed `event_outbox` events, the only way docks talk to each other (AGENTS A1.1).
 * Payloads carry ids only, never names, phones or Rx text (AGENTS A1.3, zero PII),
 * and are strict so a stray PII field is rejected rather than silently stored.
 */

const envelope = {
  id: UuidSchema,
  clinic_id: UuidSchema,
  /** Consumers dedupe on this; a retry re-sends the same key. */
  idempotency_key: z.string().min(8).max(200),
  occurred_at: TimestampSchema,
  version: z.literal(1),
};

export const EncounterCreatedPayloadSchema = z.strictObject({
  encounter_id: UuidSchema,
  patient_id: UuidSchema,
  doctor_id: UuidSchema.nullable(),
  token_number: z.number().int().positive(),
});

export const RxApprovedPayloadSchema = z.strictObject({
  prescription_id: UuidSchema,
  encounter_id: UuidSchema,
  patient_id: UuidSchema,
  prescription_version: z.number().int().positive(),
  approved_by: UuidSchema,
});

export const InvoicePaidPayloadSchema = z.strictObject({
  invoice_id: UuidSchema,
  patient_id: UuidSchema,
  encounter_id: UuidSchema.nullable(),
  /** Integer paise, never floating rupees. */
  amount_paise: z.number().int().positive(),
  currency: z.literal('INR'),
  method: z.enum(['cash', 'upi', 'card', 'other']),
});

export const EncounterCreatedEventSchema = z.strictObject({
  ...envelope,
  type: z.literal('encounter.created'),
  payload: EncounterCreatedPayloadSchema,
});
export const RxApprovedEventSchema = z.strictObject({
  ...envelope,
  type: z.literal('rx.approved'),
  payload: RxApprovedPayloadSchema,
});
export const InvoicePaidEventSchema = z.strictObject({
  ...envelope,
  type: z.literal('invoice.paid'),
  payload: InvoicePaidPayloadSchema,
});

export const OutboxEventSchema = z.discriminatedUnion('type', [
  EncounterCreatedEventSchema,
  RxApprovedEventSchema,
  InvoicePaidEventSchema,
]);
export type OutboxEvent = z.infer<typeof OutboxEventSchema>;

export const EventTypeSchema = z.enum(['encounter.created', 'rx.approved', 'invoice.paid']);
export type EventType = z.infer<typeof EventTypeSchema>;
