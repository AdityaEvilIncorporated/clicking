import {
  asRole,
  attempt,
  buildWorld,
  openStack,
  refreshMirror,
  type ClinicWorld,
  type World,
} from '@clinic-os/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * Cross-clinic isolation for every lab table (AGENTS A1.2):
 * dk_lab_lite_tests, dk_lab_lite_orders, dk_lab_lite_order_items, dk_lab_lite_results.
 */

const DOCK = 'lab-lite';
const TABLES = [
  'dk_lab_lite_tests',
  'dk_lab_lite_orders',
  'dk_lab_lite_order_items',
  'dk_lab_lite_results',
] as const;
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;
let rowsB: { test: string; order: string; item: string };

/** One row per table for a clinic, with a finished result. */
async function fill(c: ClinicWorld) {
  const id = async (text: string, params: unknown[]) =>
    String((await owner.unsafe(`${text} RETURNING id`, params as never[]))[0]?.id);
  const test = await id(
    `INSERT INTO dk_lab_lite_tests (clinic_id, name, sample_type) VALUES ($1, 'Sample test', 'Blood')`,
    [c.clinicId],
  );
  const order = await id(
    `INSERT INTO dk_lab_lite_orders (clinic_id, patient_id, encounter_id, order_number, ordered_by)
     VALUES ($1, $2, $3, 1, $4)`,
    [c.clinicId, c.patientId, c.encounterId, c.doctorId],
  );
  const item = await id(
    `INSERT INTO dk_lab_lite_order_items (clinic_id, order_id, test_id, test_name, sample_type)
     VALUES ($1, $2, $3, 'Sample test', 'Blood')`,
    [c.clinicId, order, test],
  );
  await owner`UPDATE dk_lab_lite_orders
                 SET status = 'collected', collected_by = ${c.ownerId}, collected_at = now()
               WHERE id = ${order}`;
  await owner`INSERT INTO dk_lab_lite_results (clinic_id, order_id, order_item_id, version, value, entered_by)
              VALUES (${c.clinicId}, ${order}, ${item}, 1, '1', ${c.ownerId})`;
  await owner`UPDATE dk_lab_lite_orders SET status = 'resulted', result_version = 1,
                     resulted_by = ${c.ownerId}, resulted_at = now() WHERE id = ${order}`;
  return { test, order, item };
}

beforeAll(async () => {
  w = await buildWorld(s);
  await fill(w.a);
  rowsB = await fill(w.b);
});
afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });
const clinicsSeen = (table: string) =>
  asRole(app, asA(), async (q) =>
    (await q.unsafe(`SELECT clinic_id FROM ${table}`)).map((r) => String(r.clinic_id)),
  );

/** An insert into each table that is valid except for whose clinic it is. */
const insertsFor = (c: ClinicWorld, r: typeof rowsB): [string, unknown[]][] => [
  [
    `INSERT INTO dk_lab_lite_tests (clinic_id, name, sample_type) VALUES ($1, 'Other', 'Blood')`,
    [c.clinicId],
  ],
  [
    `INSERT INTO dk_lab_lite_orders (clinic_id, patient_id, order_number, ordered_by)
     VALUES ($1, $2, 99, $3)`,
    [c.clinicId, c.patientId, w.a.ownerId],
  ],
  [
    `INSERT INTO dk_lab_lite_order_items (clinic_id, order_id, test_name, sample_type)
     VALUES ($1, $2, 'Other', 'Blood')`,
    [c.clinicId, r.order],
  ],
  [
    `INSERT INTO dk_lab_lite_results (clinic_id, order_id, order_item_id, version, value, entered_by)
     VALUES ($1, $2, $3, 2, '2', $4)`,
    [c.clinicId, r.order, r.item, w.a.ownerId],
  ],
];

describe('lab-lite tables isolation', () => {
  it('forces row security with only the dock_isolation and migration_owner policies', async () => {
    for (const table of TABLES) {
      const [t] =
        await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${table}`;
      expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const policies = await owner<{ policyname: string }[]>`
        SELECT policyname FROM pg_policies WHERE tablename = ${table} ORDER BY policyname`;
      expect(policies.map((p) => p.policyname)).toEqual(['dock_isolation', 'migration_owner']);
    }
  });

  it('is closed while the clinic lacks the dock', async () => {
    for (const table of TABLES) expect(await clinicsSeen(table)).toEqual([]);
    const ins = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO dk_lab_lite_tests (clinic_id, name, sample_type) VALUES ($1, 'x', 'Blood')`,
        [w.a.clinicId],
      ),
    );
    expect(ins.code).toBe('42501');
  });

  it('shows and accepts only the own clinic’s rows once the dock is on', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                      VALUES (${c.clinicId}, ${DOCK}, true, 'override')`;
      await refreshMirror(s, c.clinicId);
    }
    for (const table of TABLES) expect(await clinicsSeen(table)).toEqual([w.a.clinicId]);

    await asRole(app, asA(), async (q) => {
      for (const [text, params] of insertsFor(w.b, rowsB)) {
        expect([text, (await attempt(q, text, params)).code]).toEqual([text, '42501']);
      }
      for (const table of ['dk_lab_lite_tests', 'dk_lab_lite_orders']) {
        const own = table === 'dk_lab_lite_tests' ? 'active = false' : `cancel_reason = 'x'`;
        const upd = await attempt(q, `UPDATE ${table} SET ${own} WHERE clinic_id = $1`, [
          w.b.clinicId,
        ]);
        expect(upd).toEqual({ ok: true, count: 0 });
      }
      const move = await attempt(q, `UPDATE dk_lab_lite_tests SET clinic_id = $1`, [w.b.clinicId]);
      expect(move.code).toBe('42501');
    });
  });

  it('never lets the app delete lab rows, or change a stored item or result', async () => {
    await asRole(app, asA(), async (q) => {
      for (const table of TABLES) {
        expect((await attempt(q, `DELETE FROM ${table}`)).code).toBe('42501');
      }
      expect((await attempt(q, `UPDATE dk_lab_lite_results SET value = '9'`)).code).toBe('42501');
      expect((await attempt(q, `UPDATE dk_lab_lite_order_items SET unit = 'x'`)).code).toBe(
        '42501',
      );
    });
  });

  it('closes again when the dock is switched off', async () => {
    await s.control`UPDATE clinic_dock_overrides SET enabled = false
                     WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    for (const table of TABLES) expect(await clinicsSeen(table)).toEqual([]);
  });
});
