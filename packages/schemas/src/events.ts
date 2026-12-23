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

/** One lab order. The same ids for every lab event; test names and values never travel here. */
export const LabOrderPayloadSchema = z.strictObject({
  order_id: UuidSchema,
  patient_id: UuidSchema,
  encounter_id: UuidSchema.nullable(),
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
export const LabOrderedEventSchema = z.strictObject({
  ...envelope,
  type: z.literal('lab.ordered'),
  payload: LabOrderPayloadSchema,
});
export const LabResultedEventSchema = z.strictObject({
  ...envelope,
  type: z.literal('lab.resulted'),
  payload: LabOrderPayloadSchema,
});
export const LabSharedEventSchema = z.strictObject({
  ...envelope,
  type: z.literal('lab.shared'),
  payload: LabOrderPayloadSchema,
});

export const OutboxEventSchema = z.discriminatedUnion('type', [
  EncounterCreatedEventSchema,
  RxApprovedEventSchema,
  InvoicePaidEventSchema,
  LabOrderedEventSchema,
  LabResultedEventSchema,
  LabSharedEventSchema,
]);
export type OutboxEvent = z.infer<typeof OutboxEventSchema>;

/** Must match the CHECK on event_outbox.type (patient migration 0017). */
export const EventTypeSchema = z.enum([
  'encounter.created',
  'rx.approved',
  'invoice.paid',
  'lab.ordered',
  'lab.resulted',
  'lab.shared',
]);
export type EventType = z.infer<typeof EventTypeSchema>;
