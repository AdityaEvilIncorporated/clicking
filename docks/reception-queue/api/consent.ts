import { sql } from '@clinic-os/dock-sdk/server';
import { CONSENT_NOTICE_VERSION, type AskedConsent, type ConsentAnswer } from '@clinic-os/schemas';

/*
 * Consents are append-only, so the latest row is what counts; if two share a time, the refusal
 * wins. RLS keeps every read inside the clinic, also when two clinics share a phone number.
 */

type Sql = ReturnType<typeof sql>;

export type LatestAnswers = Record<AskedConsent, ConsentAnswer | null>;

/** SQL value: does the patient agree, to the notice in use? NULL when they never answered. */
export const agrees = (purpose: AskedConsent, patientId: Sql): Sql => sql`(
  SELECT k.granted AND k.notice_version = ${CONSENT_NOTICE_VERSION}
    FROM consents k
   WHERE k.patient_id = ${patientId} AND k.purpose = ${purpose}
   ORDER BY k.recorded_at DESC, k.granted ASC
   LIMIT 1)`;

/** SQL value: the patient's latest answer as a ConsentAnswer, or NULL. */
export const latestAnswer = (purpose: AskedConsent, patientId: Sql): Sql => sql`(
  SELECT jsonb_build_object('granted', k.granted, 'notice_version', k.notice_version,
                            'language', k.language, 'recorded_at', k.recorded_at)
    FROM consents k
   WHERE k.patient_id = ${patientId} AND k.purpose = ${purpose}
   ORDER BY k.recorded_at DESC, k.granted ASC
   LIMIT 1)`;
