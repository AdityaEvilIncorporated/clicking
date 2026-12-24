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
 * Cross-clinic isolation for dk_qr_checkin_submissions (AGENTS A1.2).
 * Also verifies app.public_qr_submit_checkin enforces dock enablement and clinic scope.
 */

const DOCK = 'qr-checkin';
const TABLE = 'dk_qr_checkin_submissions';
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
  for (const c of [w.a, w.b]) {
    await owner.unsafe(
      `INSERT INTO public.${TABLE} (
         clinic_id, phone, full_name, symptom_chip, consent_whatsapp, consent_ambient, language, notice_version, token_number
       )
       VALUES ($1, '+919000000111', 'Test Walk-in', 'Fever', true, true, 'en', 'v1', 1)`,
      [c.clinicId],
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
    const ins = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, phone, full_name, notice_version, token_number)
         VALUES ($1, '+919000000112', 'Test Walk-in', 'v1', 2)`,
        [w.a.clinicId],
      ),
    );
    expect(ins.code).toBe('42501');

    const fnOff = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `SELECT * FROM app.public_qr_submit_checkin($1, '+919000000112', 'Test Walk-in', NULL, NULL, 'Fever', true, false, 'en')`,
        [w.a.clinicId],
      ),
    );
    expect(fnOff.code).toBe('42501');
  });

  it('opens for Clinic A once enabled, and Clinic A still cannot read or write Clinic B rows', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                      VALUES (${c.clinicId}, ${DOCK}, true, 'override')`;
      await refreshMirror(s, c.clinicId);
    }

    const res = await asRole(app, asA(), async (q) => ({
      rows: await q.unsafe(`SELECT clinic_id FROM public.${TABLE}`),
      insB: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, phone, full_name, notice_version, token_number)
         VALUES ($1, '+919000000222', 'Test Walk-in', 'v1', 9)`,
        [w.b.clinicId],
      ),
      fnB: await attempt(
        q,
        `SELECT * FROM app.public_qr_submit_checkin($1, '+919000000222', 'Test Walk-in', NULL, NULL, 'Fever', true, false, 'en')`,
        [w.b.clinicId],
      ),
      updB: await attempt(
        q,
        `UPDATE public.${TABLE} SET symptom_chip = 'Hijack' WHERE clinic_id = $1`,
        [w.b.clinicId],
      ),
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
