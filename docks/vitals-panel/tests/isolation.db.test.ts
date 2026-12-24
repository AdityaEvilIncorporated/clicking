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
 * Cross-clinic isolation for dk_vitals_panel_entries (AGENTS A1.2).
 * vitals-panel is tier 'mvp', so buildWorld enables it by default; we explicitly disable
 * it via clinic_dock_overrides first to prove that old rows can be read but not written while off
 * (T-123), then re-enable it.
 */

const DOCK = 'vitals-panel';
const TABLE = 'dk_vitals_panel_entries';
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
  for (const c of [w.a, w.b]) {
    await owner.unsafe(
      `INSERT INTO public.${TABLE} (
         clinic_id, patient_id, encounter_id, bp_sys, bp_dia, temp_f, weight_kg, pulse, spo2, height_cm, recorded_by
       )
       VALUES ($1, $2, $3, 120, 80, 98.6, 62.0, 76, 98, 168.0, $4)`,
      [c.clinicId, c.patientId, c.encounterId, c.ownerId],
    );
  }
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const clinicsSeen = (ctx: { userId: string; clinicId: string }) =>
  asRole(app, ctx, async (q) =>
    (await q.unsafe(`SELECT clinic_id FROM public.${TABLE}`)).map((r) => String(r.clinic_id)),
  );

/** While the dock is off: the own clinic's rows can be read, and no row can be written. */
async function expectReadOnly() {
  const seen = await clinicsSeen(asA());
  expect(seen.length).toBeGreaterThan(0);
  expect(new Set(seen)).toEqual(new Set([w.a.clinicId]));
  await asRole(app, asA(), async (q) => {
    for (const c of [w.a, w.b]) {
      const ins = await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, patient_id, bp_sys, bp_dia, weight_kg)
         VALUES ($1, $2, 118, 76, 61.5)`,
        [c.clinicId, c.patientId],
      );
      expect(ins.code).toBe('42501');
    }
    expect((await attempt(q, `UPDATE public.${TABLE} SET pulse = 99`)).count).toBe(0);
    expect((await attempt(q, `DELETE FROM public.${TABLE}`)).count).toBe(0);
  });
}

describe(`${TABLE} isolation`, () => {
  it('has RLS forced and only the dock_isolation and old_records_read (+ migration_owner) policies', async () => {
    const [t] =
      await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${TABLE}`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const policies = await owner<{ policyname: string }[]>`
      SELECT policyname FROM pg_policies WHERE tablename = ${TABLE} ORDER BY policyname`;
    expect(policies.map((p) => p.policyname)).toEqual([
      'dock_isolation',
      'migration_owner',
      'old_records_read',
    ]);
  });

  it('can be read but not written while the clinic lacks the dock', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, false, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = false`;
      await refreshMirror(s, c.clinicId);
    }

    await expectReadOnly();
  });

  it('opens for Clinic A once enabled, and Clinic A still cannot read or write Clinic B rows', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, true, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
      await refreshMirror(s, c.clinicId);
    }

    const res = await asRole(app, asA(), async (q) => ({
      rows: await q.unsafe(`SELECT clinic_id FROM public.${TABLE}`),
      insOwn: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, patient_id, encounter_id, weight_kg, pulse)
         VALUES ($1, $2, $3, 61.8, 72)`,
        [w.a.clinicId, w.a.patientId, w.a.encounterId],
      ),
      updOwn: await attempt(q, `UPDATE public.${TABLE} SET spo2 = 99 WHERE clinic_id = $1`, [
        w.a.clinicId,
      ]),
      insB: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, patient_id, bp_sys, bp_dia, weight_kg)
         VALUES ($1, $2, 130, 86, 55.0)`,
        [w.b.clinicId, w.b.patientId],
      ),
      updB: await attempt(q, `UPDATE public.${TABLE} SET pulse = 99 WHERE clinic_id = $1`, [
        w.b.clinicId,
      ]),
      delB: await attempt(q, `DELETE FROM public.${TABLE} WHERE clinic_id = $1`, [w.b.clinicId]),
      moveToB: await attempt(q, `UPDATE public.${TABLE} SET clinic_id = $1 WHERE clinic_id = $2`, [
        w.b.clinicId,
        w.a.clinicId,
      ]),
    }));

    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.insOwn.ok).toBe(true);
    expect(res.updOwn.ok).toBe(true);
    expect(res.insB.code).toBe('42501');
    expect(res.updB.count).toBe(0);
    expect(res.delB.count).toBe(0);
    expect(res.moveToB.code).toBe('42501');

    const [b] = await owner.unsafe<{ pulse: number }[]>(
      `SELECT pulse FROM public.${TABLE} WHERE clinic_id = $1 LIMIT 1`,
      [w.b.clinicId],
    );
    expect(b?.pulse).toBe(76);
  });

  it('closes for writing again when the dock is switched off', async () => {
    await s.control`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    await expectReadOnly();
  });
});
