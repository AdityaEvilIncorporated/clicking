import { randomUUID } from 'node:crypto';
import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  type World,
} from '@clinic-os/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * Cross-clinic isolation for every dk_reception_queue_* table (AGENTS A1.2).
 * Note: reception-queue is in planMvp, so buildWorld enables it by default; we explicitly
 * disable it via clinic_dock_overrides first to prove RLS denies while off, then re-enable.
 */

const DOCK = 'reception-queue';
const CHECKINS_TABLE = 'dk_reception_queue_checkins';
const TRAY_TABLE = 'dk_reception_queue_print_tray';

const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;
let extraEncounterA: string;
let extraRxA: string;

beforeAll(async () => {
  w = await buildWorld(s);
  extraEncounterA = randomUUID();
  extraRxA = randomUUID();

  await owner`
    INSERT INTO encounters (id, clinic_id, patient_id, doctor_id, token_number, status)
    VALUES (${extraEncounterA}, ${w.a.clinicId}, ${w.a.patientId}, ${w.a.doctorId}, 2, 'completed')`;
  await owner`
    INSERT INTO prescriptions (id, clinic_id, encounter_id, version, status, structured_rx, approved_at, approved_by)
    VALUES (${extraRxA}, ${w.a.clinicId}, ${extraEncounterA}, 1, 'approved',
            ${owner.json({ medications: [] })}, now(), ${w.a.doctorId})`;

  for (const c of [w.a, w.b]) {
    await owner`
      INSERT INTO public.dk_reception_queue_checkins (
        clinic_id, encounter_id, patient_id, fee_status, checked_in_by
      )
      VALUES (${c.clinicId}, ${c.encounterId}, ${c.patientId}, 'upi', ${c.ownerId})`;
    await owner`
      INSERT INTO public.dk_reception_queue_print_tray (
        clinic_id, prescription_id, encounter_id, patient_id, status
      )
      VALUES (${c.clinicId}, ${c.approvedPrescriptionId}, ${c.encounterId}, ${c.patientId}, 'ready')`;
  }
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const countTableAs = (table: string, ctx: { userId: string; clinicId: string }) =>
  asRole(
    app,
    ctx,
    async (q) => (await q.unsafe(`SELECT count(*)::int AS n FROM public.${table}`))[0]?.n,
  );

describe.each([CHECKINS_TABLE, TRAY_TABLE])('%s isolation', (table) => {
  it('has RLS forced and only the dock_isolation (+ migration_owner) policies', async () => {
    const [t] =
      await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${table}`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const policies = await owner<{ policyname: string }[]>`
      SELECT policyname FROM pg_policies WHERE tablename = ${table} ORDER BY policyname`;
    expect(policies.map((p) => p.policyname)).toEqual([
      'dock_isolation',
      'migration_owner',
      ...(table === CHECKINS_TABLE ? ['owner_download'] : []),
    ]);
  });
});

describe('reception-queue cross-clinic isolation', () => {
  it('denies read and write while the clinic lacks the dock', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, false, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = false`;
      await refreshMirror(s, c.clinicId);
    }

    expect(await countTableAs(CHECKINS_TABLE, asA())).toBe(0);
    expect(await countTableAs(TRAY_TABLE, asA())).toBe(0);

    const insCheckin = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.${CHECKINS_TABLE} (clinic_id, encounter_id, patient_id, fee_status, checked_in_by)
         VALUES ($1, $2, $3, 'cash', $4)`,
        [w.a.clinicId, extraEncounterA, w.a.patientId, w.a.ownerId],
      ),
    );
    expect(insCheckin.code).toBe('42501');

    const insTray = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.${TRAY_TABLE} (clinic_id, prescription_id, encounter_id, patient_id, status)
         VALUES ($1, $2, $3, $4, 'ready')`,
        [w.a.clinicId, extraRxA, extraEncounterA, w.a.patientId],
      ),
    );
    expect(insTray.code).toBe('42501');
  });

  it('opens for Clinic A once enabled, and Clinic A cannot read or write Clinic B rows', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, true, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
      await refreshMirror(s, c.clinicId);
    }

    const res = await asRole(app, asA(), async (q) => ({
      checkins: await q.unsafe(`SELECT clinic_id FROM public.${CHECKINS_TABLE}`),
      tray: await q.unsafe(`SELECT clinic_id FROM public.${TRAY_TABLE}`),
      insOwnCheckin: await attempt(
        q,
        `INSERT INTO public.${CHECKINS_TABLE} (clinic_id, encounter_id, patient_id, fee_status, checked_in_by)
         VALUES ($1, $2, $3, 'cash', $4)`,
        [w.a.clinicId, extraEncounterA, w.a.patientId, w.a.ownerId],
      ),
      insOwnTray: await attempt(
        q,
        `INSERT INTO public.${TRAY_TABLE} (clinic_id, prescription_id, encounter_id, patient_id, status)
         VALUES ($1, $2, $3, $4, 'ready')`,
        [w.a.clinicId, extraRxA, extraEncounterA, w.a.patientId],
      ),
      insBCheckin: await attempt(
        q,
        `INSERT INTO public.${CHECKINS_TABLE} (clinic_id, encounter_id, patient_id, fee_status, checked_in_by)
         VALUES ($1, $2, $3, 'due', $4)`,
        [w.b.clinicId, w.b.encounterId, w.b.patientId, w.a.ownerId],
      ),
      insBTray: await attempt(
        q,
        `INSERT INTO public.${TRAY_TABLE} (clinic_id, prescription_id, encounter_id, patient_id, status)
         VALUES ($1, $2, $3, $4, 'ready')`,
        [w.b.clinicId, w.b.approvedPrescriptionId, w.b.encounterId, w.b.patientId],
      ),
      updBCheckin: await attempt(
        q,
        `UPDATE public.${CHECKINS_TABLE} SET fee_status = 'cash' WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
      delBTray: await attempt(q, `DELETE FROM public.${TRAY_TABLE} WHERE clinic_id = $1`, [
        w.b.clinicId,
      ]),
    }));

    expect(res.checkins.length).toBeGreaterThan(0);
    expect(res.checkins.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.tray.length).toBeGreaterThan(0);
    expect(res.tray.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.insOwnCheckin.ok).toBe(true);
    expect(res.insOwnTray.ok).toBe(true);
    expect(res.insBCheckin.code).toBe('42501');
    expect(res.insBTray.code).toBe('42501');
    expect(res.updBCheckin.count).toBe(0);
    expect(res.delBTray.count).toBe(0);
  });

  it('closes again when the dock is switched off', async () => {
    await s.control`
      UPDATE clinic_dock_overrides SET enabled = false
       WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    expect(await countTableAs(CHECKINS_TABLE, asA())).toBe(0);
    expect(await countTableAs(TRAY_TABLE, asA())).toBe(0);
  });
});
