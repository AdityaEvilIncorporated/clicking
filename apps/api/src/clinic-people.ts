import type { Tx } from '@clinic-os/db/client';
import type { ClinicPerson } from '@clinic-os/dock-sdk/server';
import { sql } from 'drizzle-orm';

/** This clinic's active owners and doctors, by name (plus cabin when set). Control plane only. */
export async function ownersAndDoctors(tx: Tx, clinicId: string): Promise<ClinicPerson[]> {
  const rows = await tx.execute<{ id: string; name: string; cabin: string | null }>(sql`
    SELECT u.id,
           u.full_name AS name,
           nullif(btrim(m.doctor_profile->>'cabin'), '') AS cabin
      FROM clinic_memberships m
      JOIN users u ON u.id = m.user_id
     WHERE m.clinic_id = ${clinicId}::uuid
       AND m.active
       AND m.role IN ('owner', 'doctor')
     ORDER BY u.full_name, u.id
  `);
  return rows.map(({ id, name, cabin }) => ({ id, name, ...(cabin ? { cabin } : {}) }));
}
