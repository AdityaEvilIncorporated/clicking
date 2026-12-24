import { sql } from '@clinic-os/dock-sdk/server';
import type { AskedConsent, ConsentAnswer } from '@clinic-os/schemas';

/*
 * Consents are append-only, so the latest row is what counts; if two share a time, the refusal
 * wins. RLS keeps every read inside the clinic, also when two clinics share a phone number.
 */

type Sql = ReturnType<typeof sql>;

export type LatestAnswers = Record<AskedConsent, ConsentAnswer | null>;

/** SQL value: does encounter e's patient agree, to the notice in use? NULL when never answered. */
export const agrees = (purpose: AskedConsent): Sql => sql`(
  SELECT c.agreed FROM app.latest_consent(e.clinic_id, e.patient_id, ${purpose}) c)`;

/** SQL value: the patient's latest answer as a ConsentAnswer, or NULL. */
export const latestAnswer = (purpose: AskedConsent, patientId: Sql): Sql => sql`(
  SELECT jsonb_build_object('granted', k.granted, 'notice_version', k.notice_version,
                            'language', k.language, 'recorded_at', k.recorded_at)
    FROM consents k
   WHERE k.patient_id = ${patientId} AND k.purpose = ${purpose}
   ORDER BY k.recorded_at DESC, k.granted ASC
   LIMIT 1)`;
