// Drizzle schema (T-005), split by database since T-018 (D-024):
//   ./schema/control.ts  the control plane (zero PHI)
//   ./schema/patient.ts  a patient DB (shared or BYO), reached via getClinicDb(clinicId)
// The SQL migrations are the source of truth for DDL, RLS and grants; the drift test checks each
// set against its own migrated database. Allowed values come from @clinic-os/schemas.
import { controlTables } from './schema/control';
import { patientTables } from './schema/patient';

export * from './schema/shared';
export * from './schema/control';
export * from './schema/patient';

/** Both sets (typing only: no single database holds all of them). */
export const tables = { ...controlTables, ...patientTables } as const;
