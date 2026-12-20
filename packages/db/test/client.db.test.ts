import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, withClinic, withUser } from '../src/client';
import { clinicMemberships, patients } from '../src/schema';
import { CONTROL_APP_URL, PATIENT_APP_URL } from './env';
import { buildWorld, openStack, type World } from './world';

const s = openStack();
// One connection, so a leaked setting would show up in the next query. Patient DB (clinical rows).
const handle = createDb(PATIENT_APP_URL, { max: 1 });
// The control plane (memberships, clinic picker).
const control = createDb(CONTROL_APP_URL, { max: 1 });
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
});

afterAll(async () => {
  await Promise.all([s.end(), handle.sql.end(), control.sql.end()]);
});

describe('withClinic / withUser (Drizzle, clinic_app role)', () => {
  it('withClinic returns only the current clinic rows', async () => {
    const rows = await withClinic(
      handle.db,
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      (tx) => tx.select({ id: patients.id, clinic_id: patients.clinic_id }).from(patients),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    const other = await withClinic(
      handle.db,
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      (tx) => tx.select().from(patients).where(eq(patients.id, w.b.patientId)),
    );
    expect(other).toHaveLength(0);
  });

  it('a clinicId the user is not a member of yields nothing', async () => {
    const rows = await withClinic(
      handle.db,
      { userId: w.a.doctorId, clinicId: w.b.clinicId },
      (tx) => tx.select().from(patients),
    );
    expect(rows).toHaveLength(0);
  });

  it('nothing leaks after the transaction on the same pooled connection', async () => {
    await withClinic(handle.db, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (tx) =>
      tx.select().from(patients),
    );
    const after = await handle.db.select().from(patients);
    expect(after).toHaveLength(0);
  });

  it('withUser lists the user’s own memberships (clinic picker) but no clinical rows', async () => {
    const memberships = await withUser(control.db, { userId: w.a.doctorId }, (tx) =>
      tx.select().from(clinicMemberships),
    );
    const res = {
      memberships,
      patients: await withUser(handle.db, { userId: w.a.doctorId }, (tx) =>
        tx.select().from(patients),
      ),
    };
    expect(res.memberships.map((m) => m.clinic_id)).toEqual([w.a.clinicId]);
    expect(res.patients).toHaveLength(0);
  });

  it('rejects non-uuid ids before touching the database', async () => {
    await expect(
      withClinic(handle.db, { userId: 'x', clinicId: w.a.clinicId }, (tx) =>
        tx.select().from(patients),
      ),
    ).rejects.toThrow(/userId must be a uuid/);
  });

  it('inserts through withClinic land in the current clinic only', async () => {
    const [row] = await withClinic(
      handle.db,
      { userId: w.a.doctorId, clinicId: w.a.clinicId },
      (tx) =>
        tx
          .insert(patients)
          .values({ clinic_id: w.a.clinicId, phone: '+919000011111', full_name: 'Test Walk-in' })
          .returning({ id: patients.id }),
    );
    expect(row?.id).toBeDefined();
    await expect(
      withClinic(handle.db, { userId: w.a.doctorId, clinicId: w.a.clinicId }, (tx) =>
        tx
          .insert(patients)
          .values({ clinic_id: w.b.clinicId, phone: '+919000011112', full_name: 'Test Intruder' }),
      ),
    ).rejects.toThrow();
  });
});
