import type { Tx } from '@clinic-os/db/client';
import { sql } from '@clinic-os/dock-sdk/server';
import { CONSENT_NOTICE_VERSION } from '@clinic-os/schemas';

/*
 * The patient's voice-recording consent, read on the server for every request that carries voice
 * (T-065). This is the dock's only consent check. An agreement to an older notice doesn't count
 * (T-093): the patient has to be asked again.
 *
 * Consents are append-only and a withdrawal is a new row with granted = false, so only the latest
 * row counts. If two rows share a timestamp, the refusal wins.
 */

export interface VoiceConsent {
  /** The patient agreed, to the notice in use now. */
  granted: boolean;
  /** Version of the notice shown with the latest decision; null when none was ever recorded. */
  noticeVersion: string | null;
}

interface ConsentRow extends Record<string, unknown> {
  granted: boolean | null;
  notice_version: string | null;
}

/** null = no such encounter in the current clinic (RLS hides other clinics' encounters). */
export async function readVoiceConsent(tx: Tx, encounterId: string): Promise<VoiceConsent | null> {
  const rows = (await tx.execute<ConsentRow>(sql`
    SELECT k.granted, k.notice_version
      FROM encounters e
      LEFT JOIN LATERAL (
             SELECT granted, notice_version
               FROM consents
              WHERE clinic_id = e.clinic_id
                AND patient_id = e.patient_id
                AND purpose = 'ambient_recording'
              ORDER BY recorded_at DESC, granted ASC
              LIMIT 1) k ON true
     WHERE e.id = ${encounterId}::uuid`)) as unknown as ConsentRow[];
  const row = rows[0];
  if (!row) return null;
  return {
    granted: row.granted === true && row.notice_version === CONSENT_NOTICE_VERSION,
    noticeVersion: row.notice_version,
  };
}
