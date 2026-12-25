import type { Tx } from '@clinic-os/db/client';
import type { Role } from '@clinic-os/schemas';
import { sql } from 'drizzle-orm';
import { createMiddleware } from 'hono/factory';
import { SHARED_SETTINGS } from '../settings';
import { clinicTx, type DockEnv, type DockErrorCode } from './hono';

/*
 * Who may do front desk work (T-129): the owner, reception and nurses always, a doctor only while
 * the clinic's owner has switched it on. This file is the only place that decides it. The docks
 * use requireFrontDesk(), the station's own routes call worksFrontDesk().
 */

/** Where the owner's switch is saved (dock_settings, patient 0021: only an owner can write it). */
export const DOCTORS_FRONT_DESK = {
  dock_id: SHARED_SETTINGS,
  key: 'doctors_front_desk',
} as const;

/** The answer for a doctor who may not do front desk work, on every route. */
export const FRONT_DESK_ONLY = 'front_desk_only';

const FRONT_DESK_ROLES: readonly Role[] = ['owner', 'receptionist', 'nurse'];

/** The switch itself. Off until an owner turns it on, and off for any value that is not `true`. */
export async function doctorsWorkFrontDesk(tx: Tx, clinicId: string): Promise<boolean> {
  const [row] = await tx.execute<{ on: boolean }>(sql`
    SELECT value = 'true'::jsonb AS on
      FROM dock_settings
     WHERE clinic_id = ${clinicId}::uuid
       AND dock_id = ${DOCTORS_FRONT_DESK.dock_id}
       AND key = ${DOCTORS_FRONT_DESK.key}
  `);
  return row?.on === true;
}

/** Runs a query in the caller's clinic. */
export type ClinicRead = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export interface Caller {
  clinicId: string;
  userId: string;
  role: Role | undefined;
}

/** May this person do front desk work? If the switch can't be read, the answer for a doctor is no. */
export async function worksFrontDesk(caller: Caller, read: ClinicRead): Promise<boolean> {
  if (!caller.role) return false;
  if (FRONT_DESK_ROLES.includes(caller.role)) return true;
  if (caller.role !== 'doctor') return false;
  try {
    return await read((tx) => doctorsWorkFrontDesk(tx, caller.clinicId));
  } catch {
    return false;
  }
}

/** SQL: this prescription (`pr`) of this visit (`e`) is one of the doctor's own patients'. */
export const ownPrescription = (userId: string) =>
  sql`(pr.approved_by = ${userId}::uuid OR e.doctor_id = ${userId}::uuid)`;

/** May this person print or send this prescription? A doctor: only for their own patients. */
export async function maySendPrescription(
  caller: Caller,
  prescriptionId: string,
  read: ClinicRead,
): Promise<boolean> {
  if (await worksFrontDesk(caller, read)) return true;
  if (caller.role !== 'doctor') return false;
  return read(async (tx) => {
    const rows = await tx.execute(sql`
      SELECT 1
        FROM prescriptions pr
        JOIN encounters e ON e.clinic_id = pr.clinic_id AND e.id = pr.encounter_id
       WHERE pr.clinic_id = ${caller.clinicId}::uuid
         AND pr.id = ${prescriptionId}::uuid
         AND ${ownPrescription(caller.userId)}
    `);
    return rows.length > 0;
  });
}

/**
 * 403 `front_desk_only` for a doctor, unless the clinic lets doctors work at the front desk. Then,
 * and for everyone else, `roles` decides, as with requireRole().
 */
export function requireFrontDesk(...roles: Role[]) {
  return createMiddleware<DockEnv>(async (c, next) => {
    const clinic = c.get('clinic');
    const role = c.get('role');
    if (!clinic || !role) return c.json({ error: 'unauthenticated' satisfies DockErrorCode }, 401);
    if (!(await worksFrontDesk({ ...clinic, role }, (fn) => clinicTx(c, fn))))
      return c.json({ error: FRONT_DESK_ONLY satisfies DockErrorCode }, 403);
    if (!roles.includes(role))
      return c.json({ error: 'role_not_allowed' satisfies DockErrorCode }, 403);
    await next();
  });
}
