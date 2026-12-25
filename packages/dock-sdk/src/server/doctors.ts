import type { Tx } from '@clinic-os/db/client';
import { sql } from 'drizzle-orm';

/** A person of the clinic with the name to show. */
export interface ClinicPerson {
  id: string;
  name: string;
}

/**
 * The people of the current clinic who see patients: active doctors, and owners who have saved
 * their own registration. A clinic where nobody has yet falls back to its owners. Only one of
 * these can be a visit's doctor.
 */
export async function clinicDoctorIds(tx: Tx): Promise<Set<string>> {
  const rows = await tx.execute<{ user_id: string; sees_patients: boolean }>(sql`
    SELECT m.user_id,
           m.role = 'doctor' OR EXISTS (
             SELECT 1 FROM owner_registrations o
              WHERE o.clinic_id = app.current_clinic_id() AND o.user_id = m.user_id
           ) AS sees_patients
      FROM app.current_clinic_members() m
     WHERE m.role IN ('owner', 'doctor')
  `);
  const seeing = rows.filter((r) => r.sees_patients);
  return new Set((seeing.length > 0 ? seeing : rows).map((r) => r.user_id));
}
