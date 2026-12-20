import { asRole, attempt, buildWorld, openStack, refreshMirror, type World } from '@clinic-os/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * Cross-clinic isolation for dk_quick_dictate_clips (AGENTS A1.2, T-023).
 * Verifies:
 *  - FORCE RLS + exact dock_isolation (+ migration_owner) policies
 *  - Complete denial when quick-dictate is disabled via has_dock()
 *  - Clinic A cannot read, insert, update, delete, or reassign Clinic B clip rows
 *  - Composite FK (clinic_id, encounter_id) rejects pointing Clinic A clip at Clinic B encounter
 */

const DOCK = 'quick-dictate';
const TABLE = 'dk_quick_dictate_clips';
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;
const clipA = randomUUID();
const clipB = randomUUID();

beforeAll(async () => {
  w = await buildWorld(s);
  for (const [cid, c] of [
    [clipA, w.a],
    [clipB, w.b],
  ] as const) {
    await owner.unsafe(
      `INSERT INTO public.${TABLE} (id, clinic_id, encounter_id, created_by, status, duration_ms)
       VALUES ($1, $2, $3, $4, 'wiped', 12000)`,
      [cid, c.clinicId, c.encounterId, c.doctorId],
    );
  }
});

afterAll(async () => {
  await s.end();
});

const asA = () => ({ userId: w.a.ownerId, clinicId: w.a.clinicId });

const enable = async (on: boolean) => {
  for (const c of [w.a, w.b]) {
    await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                    VALUES (${c.clinicId}, ${DOCK}, ${on}, 'override')
                    ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = EXCLUDED.enabled`;
    await refreshMirror(s, c.clinicId);
  }
};

describe(`${TABLE} isolation`, () => {
  it('has RLS forced and only the dock_isolation (+ migration_owner) policies', async () => {
    const [t] = await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${TABLE}`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const policies = await owner<{ policyname: string }[]>`
      SELECT policyname FROM pg_policies WHERE tablename = ${TABLE} ORDER BY policyname`;
    expect(policies.map((p) => p.policyname)).toEqual(['dock_isolation', 'migration_owner']);
  });

  it('is denied entirely while the clinic lacks the quick-dictate dock', async () => {
    await enable(false);
    const res = await asRole(app, asA(), async (q) => ({
      count: (await q.unsafe(`SELECT count(*)::int AS n FROM public.${TABLE}`))[0]?.n,
      ins: await attempt(
        q,
        `INSERT INTO public.${TABLE} (id, clinic_id, encounter_id, created_by, status, duration_ms)
         VALUES ($1, $2, $3, $4, 'processing', 5000)`,
        [randomUUID(), w.a.clinicId, w.a.encounterId, w.a.ownerId],
      ),
    }));
    expect(res.count).toBe(0);
    expect(res.ins.code).toBe('42501');
  });

  it('Clinic A sees and writes only its own rows when quick-dictate is enabled', async () => {
    await enable(true);
    const mine = randomUUID();
    const res = await asRole(app, asA(), async (q) => ({
      rows: await q.unsafe(`SELECT id, clinic_id FROM public.${TABLE}`),
      insOwn: await attempt(
        q,
        `INSERT INTO public.${TABLE} (id, clinic_id, encounter_id, created_by, status, duration_ms)
         VALUES ($1, $2, $3, $4, 'processing', 15000)`,
        [mine, w.a.clinicId, w.a.encounterId, w.a.ownerId],
      ),
      insB: await attempt(
        q,
        `INSERT INTO public.${TABLE} (id, clinic_id, encounter_id, created_by, status, duration_ms)
         VALUES ($1, $2, $3, $4, 'processing', 15000)`,
        [randomUUID(), w.b.clinicId, w.b.encounterId, w.a.ownerId],
      ),
      updB: await attempt(
        q,
        `UPDATE public.${TABLE} SET duration_ms = 9999 WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
      delB: await attempt(
        q,
        `DELETE FROM public.${TABLE} WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
      moveToB: await attempt(
        q,
        `UPDATE public.${TABLE} SET clinic_id = $1 WHERE id = $2`,
        [w.b.clinicId, clipA],
      ),
      crossClinicFk: await attempt(
        q,
        `INSERT INTO public.${TABLE} (id, clinic_id, encounter_id, created_by, status, duration_ms)
         VALUES ($1, $2, $3, $4, 'processing', 5000)`,
        [randomUUID(), w.a.clinicId, w.b.encounterId, w.a.ownerId],
      ),
      tooLongCheck: await attempt(
        q,
        `INSERT INTO public.${TABLE} (id, clinic_id, encounter_id, created_by, status, duration_ms)
         VALUES ($1, $2, $3, $4, 'processing', 60001)`,
        [randomUUID(), w.a.clinicId, w.a.encounterId, w.a.ownerId],
      ),
    }));

    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.insOwn.ok).toBe(true);
    expect(res.insB.code).toBe('42501');
    expect(res.updB.count).toBe(0);
    expect(res.delB.count).toBe(0);
    expect(res.moveToB.code).toBe('42501');
    expect(res.crossClinicFk.code).toBe('23503');
    expect(res.tooLongCheck.code).toBe('23514');

    const [bRow] = await owner.unsafe(`SELECT duration_ms FROM public.${TABLE} WHERE id = $1`, [clipB]);
    expect(bRow?.duration_ms).toBe(12000);
  });
});
