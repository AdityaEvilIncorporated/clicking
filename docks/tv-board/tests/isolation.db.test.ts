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
 * Cross-clinic isolation for dk_tv_board_devices (AGENTS A1.2).
 * Also verifies dk_tv_board_resolve_device enforces dock enablement and clinic scope.
 */

const DOCK = 'tv-board';
const TABLE = 'dk_tv_board_devices';
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
  // buildWorld seeds a tv-board override; clear it so this suite verifies off -> on -> off transitions.
  await s.control`
    DELETE FROM clinic_dock_overrides
     WHERE clinic_id IN (${w.a.clinicId}, ${w.b.clinicId})
       AND dock_id = ${DOCK}`;
  for (const c of [w.a, w.b]) {
    await refreshMirror(s, c.clinicId);
    const code = `tv-${c.clinicId.replace(/-/g, '')}-seed0001`;
    await owner.unsafe(
      `INSERT INTO public.${TABLE} (
         clinic_id, device_code, label, cabin_label, clinic_name, clinic_slug, doctor_display, show_patient_name, show_qr_footer, created_by
       )
       VALUES ($1, $2, 'Main TV', 'Cabin 1', 'Test Clinic', 'test-clinic', 'Dr. Test', false, true, $3)`,
      [c.clinicId, code, c.ownerId],
    );
  }
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const countAs = (ctx: { userId: string; clinicId: string }) =>
  asRole(
    app,
    ctx,
    async (q) => (await q.unsafe(`SELECT count(*)::int AS n FROM public.${TABLE}`))[0]?.n,
  );

describe(`${TABLE} isolation`, () => {
  it('has RLS forced and only the dock_isolation (+ migration_owner) policies', async () => {
    const [t] =
      await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${TABLE}`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const policies = await owner<{ policyname: string }[]>`
      SELECT policyname FROM pg_policies WHERE tablename = ${TABLE} ORDER BY policyname`;
    expect(policies.map((p) => p.policyname)).toEqual(['dock_isolation', 'migration_owner']);
  });

  it('is denied entirely while the clinic lacks the dock', async () => {
    expect(await countAs(asA())).toBe(0);
    const codeA = `tv-${w.a.clinicId.replace(/-/g, '')}-off00001`;
    const ins = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, device_code, label, created_by)
         VALUES ($1, $2, 'Off TV', $3)`,
        [w.a.clinicId, codeA, w.a.ownerId],
      ),
    );
    expect(ins.code).toBe('42501');

    const seedCodeA = `tv-${w.a.clinicId.replace(/-/g, '')}-seed0001`;
    const fnOff = await asRole(app, asA(), (q) =>
      attempt(q, `SELECT * FROM public.dk_tv_board_resolve_device($1)`, [seedCodeA]),
    );
    expect(fnOff.code).toBe('42501');

    const fnV2Off = await asRole(app, asA(), (q) =>
      attempt(q, `SELECT * FROM public.dk_tv_board_resolve_device_v2($1)`, [seedCodeA]),
    );
    expect(fnV2Off.code).toBe('42501');
  });

  it('opens for Clinic A once enabled, and Clinic A still cannot read or write Clinic B rows', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                      VALUES (${c.clinicId}, ${DOCK}, true, 'override')
                      ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = true`;
      await refreshMirror(s, c.clinicId);
    }

    const codeB = `tv-${w.b.clinicId.replace(/-/g, '')}-seed0001`;
    const codeBNew = `tv-${w.b.clinicId.replace(/-/g, '')}-hack0001`;

    const res = await asRole(app, asA(), async (q) => ({
      rows: await q.unsafe(`SELECT clinic_id FROM public.${TABLE}`),
      insB: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, device_code, label, created_by)
         VALUES ($1, $2, 'Hijack TV', $3)`,
        [w.b.clinicId, codeBNew, w.a.ownerId],
      ),
      fnB: await attempt(q, `SELECT * FROM public.dk_tv_board_resolve_device($1)`, [codeB]),
      fnV2B: await attempt(q, `SELECT * FROM public.dk_tv_board_resolve_device_v2($1)`, [codeB]),
      updB: await attempt(q, `UPDATE public.${TABLE} SET label = 'Hijacked' WHERE clinic_id = $1`, [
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
    expect(res.insB.code).toBe('42501');
    expect(res.fnB.code).toBe('42501');
    expect(res.fnV2B.code).toBe('42501');
    expect(res.updB.count).toBe(0);
    expect(res.delB.count).toBe(0);
    expect(res.moveToB.code).toBe('42501');
  });

  it('closes again when the dock is switched off', async () => {
    await s.control`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    expect(await countAs(asA())).toBe(0);
  });
});
