import { z } from 'zod';
import { LanguageSchema, NonEmptyStringSchema, TimestampSchema, UuidSchema } from './common';

export const ConsentPurposeSchema = z.enum(['ambient_recording', 'whatsapp_rx', 'abdm_share']);
export type ConsentPurpose = z.infer<typeof ConsentPurposeSchema>;

/** One consent decision. Withdrawal is a new row with granted=false, never an update. */
export const ConsentSchema = z.strictObject({
  id: UuidSchema,
  clinic_id: UuidSchema,
  patient_id: UuidSchema,
  purpose: ConsentPurposeSchema,
  granted: z.boolean(),
  /** Version of the notice the patient was shown, e.g. "2026-12-v1". */
  notice_version: NonEmptyStringSchema,
  language: LanguageSchema,
  recorded_by: UuidSchema,
  recorded_at: TimestampSchema,
});
export type Consent = z.infer<typeof ConsentSchema>;
