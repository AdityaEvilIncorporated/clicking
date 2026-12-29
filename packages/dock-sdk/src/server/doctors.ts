import type { Tx } from '@clinic-os/db/client';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { SHARED_SETTINGS } from '../settings';

/** A person of the clinic with the name to show. */
export interface ClinicPerson {
  id: string;
  name: string;
  /** Optional consultation cabin / room label from the doctor's profile. */
  cabin?: string | null;
}

/** Where each doctor's own fee is saved (dock_settings, patient 0021: only an owner writes it). */
export const DOCTOR_FEES = { dock_id: SHARED_SETTINGS, key: 'doctor_fees' } as const;

/** Whole rupees by user id. The same limits as the clinic's consultation fee. */
export const DoctorFeesSchema = z.record(z.uuid(), z.number().int().min(0).max(50_000));
export type DoctorFees = z.infer<typeof DoctorFeesSchema>;

/** The fees the owner set for single doctors (T-175). Anyone not in it has the clinic's fee. */
export async function doctorFees(tx: Tx, clinicId: string): Promise<DoctorFees> {
  const [row] = await tx.execute<{ value: unknown }>(sql`
    SELECT value
      FROM dock_settings
     WHERE clinic_id = ${clinicId}::uuid
       AND dock_id = ${DOCTOR_FEES.dock_id}
       AND key = ${DOCTOR_FEES.key}
  `);
  return DoctorFeesSchema.safeParse(row?.value).data ?? {};
}

/**
 * The people of the current clinic who see patients: active doctors, and owners who have saved
 * their own registration. A clinic where nobody has yet falls back to its owners. Only one of
 * these can be a visit's doctor. With each comes their own fee, or null for the clinic's fee.
 */
export async function clinicDoctors(tx: Tx): Promise<Map<string, number | null>> {
  const rows = await tx.execute<{ user_id: string; sees_patients: boolean; fees: unknown }>(sql`
    SELECT m.user_id,
           m.role = 'doctor' OR EXISTS (
             SELECT 1 FROM owner_registrations o
              WHERE o.clinic_id = app.current_clinic_id() AND o.user_id = m.user_id
           ) AS sees_patients,
           (SELECT s.value FROM dock_settings s
             WHERE s.clinic_id = app.current_clinic_id()
               AND s.dock_id = ${DOCTOR_FEES.dock_id} AND s.key = ${DOCTOR_FEES.key}) AS fees
      FROM app.current_clinic_members() m
     WHERE m.role IN ('owner', 'doctor')
  `);
  const fees = DoctorFeesSchema.safeParse(rows[0]?.fees).data ?? {};
  const seeing = rows.filter((r) => r.sees_patients);
  return new Map(
    (seeing.length > 0 ? seeing : rows).map((r) => [r.user_id, fees[r.user_id] ?? null]),
  );
}

/** Who sees patients in the current clinic: clinicDoctors() without the fees. */
export const clinicDoctorIds = async (tx: Tx): Promise<Set<string>> =>
  new Set((await clinicDoctors(tx)).keys());
