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
 * Cross-clinic isolation for dk_fee_tally_entries and dk_fee_tally_day_closes (AGENTS A1.2).
 * fee-tally is tier 'mvp', so buildWorld enables it by default; we explicitly disable it via
 * clinic_dock_overrides first to prove RLS denies while off, then re-enable it.
 */

const DOCK = 'fee-tally';
const TABLE = 'dk_fee_tally_entries';
const CLOSES = 'dk_fee_tally_day_closes';
const s = openStack();
const owner = s.patient;
const app = s.patientApp;
let w: World;

beforeAll(async () => {
  w = await buildWorld(s);
  for (const c of [w.a, w.b]) {
    await owner`
      INSERT INTO public.dk_fee_tally_entries (
        clinic_id, encounter_id, patient_id, fee_status, amount_paise, recorded_by
      )
      VALUES (${c.clinicId}, ${c.encounterId}, ${c.patientId}, 'upi', 50000, ${c.ownerId})`;
    await owner`
      INSERT INTO public.dk_fee_tally_day_closes (
        clinic_id, business_date, opening_cash_paise, cash_received_paise, expected_cash_paise,
        counted_cash_paise, difference_paise, closed_by
      )
      VALUES (${c.clinicId}, '2026-12-01', 0, 0, 0, 0, 0, ${c.ownerId})`;
    await owner`
      INSERT INTO public.dk_fee_tally_cash_outs (clinic_id, amount_paise, purpose, paid_by)
      VALUES (${c.clinicId}, 100, 'Printer paper', ${c.ownerId})`;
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
    expect(policies.map((p) => p.policyname)).toEqual([
      'dock_isolation',
      'migration_owner',
      'owner_download',
    ]);
  });

  it('is denied entirely while the clinic lacks the dock', async () => {
    for (const c of [w.a, w.b]) {
      await s.control`
        INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
        VALUES (${c.clinicId}, ${DOCK}, false, 'override')
        ON CONFLICT (clinic_id, dock_id) DO UPDATE SET enabled = false`;
      await refreshMirror(s, c.clinicId);
    }

    expect(await countAs(asA())).toBe(0);
    const ins = await asRole(app, asA(), (q) =>
      attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, encounter_id, patient_id, fee_status, amount_paise, recorded_by)
         VALUES ($1, $2, $3, 'cash', 50000, $4)`,
        [w.a.clinicId, w.a.encounterId, w.a.patientId, w.a.ownerId],
      ),
    );
    expect(ins.code).toBe('42501');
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
      updOwn: await attempt(
        q,
        `UPDATE public.${TABLE} SET fee_status = 'cash' WHERE clinic_id = $1`,
        [w.a.clinicId],
      ),
      insB: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, encounter_id, patient_id, fee_status, amount_paise, recorded_by)
         VALUES ($1, $2, $3, 'cash', 40000, $4)`,
        [w.b.clinicId, w.b.encounterId, w.b.patientId, w.a.ownerId],
      ),
      updB: await attempt(
        q,
        `UPDATE public.${TABLE} SET amount_paise = 99900 WHERE clinic_id = $1`,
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
    expect(res.updOwn.ok).toBe(true);
    expect(res.insB.code).toBe('42501');
    expect(res.updB.count).toBe(0);
    expect(res.delB.count).toBe(0);
    expect(res.moveToB.code).toBe('42501');

    const [b] = await owner.unsafe(
      `SELECT fee_status, amount_paise FROM public.${TABLE} WHERE clinic_id = $1`,
      [w.b.clinicId],
    );
    expect(b?.fee_status).toBe('upi');
    expect(b?.amount_paise).toBe(50000);
  });

  it('isolates day closes, keeps them write-once, and shows them only with the dock on', async () => {
    const [t] =
      await owner`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ${CLOSES}`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

    const res = await asRole(app, asA(), async (q) => ({
      rows: await q.unsafe(`SELECT clinic_id FROM public.${CLOSES}`),
      insB: await attempt(
        q,
        `INSERT INTO public.${CLOSES} (
           clinic_id, business_date, opening_cash_paise, cash_received_paise, expected_cash_paise,
           counted_cash_paise, difference_paise, closed_by
         ) VALUES ($1, '2026-12-02', 0, 0, 0, 0, 0, $2)`,
        [w.b.clinicId, w.a.ownerId],
      ),
      reopenB: await attempt(
        q,
        `UPDATE public.${CLOSES}
            SET reopened_at = now(), reopened_by = $2, reopen_reason = 'hijack' WHERE clinic_id = $1`,
        [w.b.clinicId, w.a.ownerId],
      ),
      edit: await attempt(q, `UPDATE public.${CLOSES} SET note = 'edited'`),
      del: await attempt(q, `DELETE FROM public.${CLOSES}`),
    }));
    expect(res.rows.map((r) => r.clinic_id)).toEqual([w.a.clinicId]);
    expect(res.insB.code).toBe('42501');
    expect(res.reopenB).toMatchObject({ ok: true, count: 0 });
    expect(res.edit.code).toBe('42501');
    expect(res.del.code).toBe('42501');
  });

  it('isolates cash paid out, and lets the app only cancel its own entries', async () => {
    const [t] = await owner`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'dk_fee_tally_cash_outs'`;
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const cancel = `UPDATE public.dk_fee_tally_cash_outs
        SET cancelled_at = now(), cancelled_by = $2, cancel_reason = 'x' WHERE clinic_id = $1`;
    const res = await asRole(app, asA(), async (q) => ({
      rows: await q.unsafe('SELECT clinic_id FROM public.dk_fee_tally_cash_outs'),
      insB: await attempt(
        q,
        `INSERT INTO public.dk_fee_tally_cash_outs (clinic_id, amount_paise, purpose, paid_by)
         VALUES ($1, 100, 'Hack', $2)`,
        [w.b.clinicId, w.a.ownerId],
      ),
      cancelB: await attempt(q, cancel, [w.b.clinicId, w.a.ownerId]),
      cancelA: await attempt(q, cancel, [w.a.clinicId, w.a.ownerId]),
      edit: await attempt(q, 'UPDATE public.dk_fee_tally_cash_outs SET amount_paise = 1'),
      del: await attempt(q, 'DELETE FROM public.dk_fee_tally_cash_outs'),
    }));
    expect(res.rows.map((r) => r.clinic_id)).toEqual([w.a.clinicId]);
    expect(res.insB.code).toBe('42501');
    expect(res.cancelB).toMatchObject({ ok: true, count: 0 });
    expect(res.cancelA).toMatchObject({ ok: true, count: 1 });
    expect(res.edit.code).toBe('42501');
    expect(res.del.code).toBe('42501');
  });

  it('closes again when the dock is switched off', async () => {
    await s.control`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshMirror(s, w.a.clinicId);
    expect(await countAs(asA())).toBe(0);
    const closes = await asRole(app, asA(), (q) =>
      q.unsafe(`SELECT clinic_id FROM public.${CLOSES}`),
    );
    expect(closes).toHaveLength(0);
  });
});
