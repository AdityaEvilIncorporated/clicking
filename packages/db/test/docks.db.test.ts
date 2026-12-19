import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appSql, asRole, attempt, buildWorld, ownerSql, type World } from './world';

/*
 * has_dock() and the dk_<dock>_* isolation template (AGENTS A1.2). A throwaway dock table is
 * created with app.enable_dock_rls(), exactly as T-006's generator will emit it.
 */

const owner = ownerSql();
const app = appSql();
let w: World;
const DOCK = 'test-notes';
const TABLE = 'dk_test_notes_items';

beforeAll(async () => {
  w = await buildWorld(owner);
  await owner`INSERT INTO docks (id, name, tier, description)
              VALUES (${DOCK}, 'Test notes', 'shell', 'Test-only dock') ON CONFLICT DO NOTHING`;
  await owner.unsafe(`
    CREATE TABLE IF NOT EXISTS public.${TABLE} (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL REFERENCES clinics (id),
      body text NOT NULL
    )`);
  const [installed] =
    await owner`SELECT count(*)::int AS n FROM pg_policies WHERE tablename = ${TABLE}`;
  if (installed?.n === 0)
    await owner`SELECT app.enable_dock_rls(${`public.${TABLE}`}::regclass, ${DOCK})`;
  await owner.unsafe(
    `INSERT INTO public.${TABLE} (clinic_id, body) VALUES ($1, 'note a'), ($2, 'note b')`,
    [w.a.clinicId, w.b.clinicId],
  );
});

afterAll(async () => {
  await Promise.all([owner.end(), app.end()]);
});

const hasDock = (ctx: { userId: string; clinicId: string }, clinicId: string, dock: string) =>
  asRole(
    app,
    ctx,
    async (q) => (await q`SELECT app.has_dock(${clinicId}, ${dock}) AS v`)[0]?.v as boolean,
  );

describe('has_dock()', () => {
  it('is true for a dock in the live plan and false for one outside it', async () => {
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    expect(await hasDock(ctx, w.a.clinicId, 'reception-queue')).toBe(true);
    expect(await hasDock(ctx, w.a.clinicId, 'billing')).toBe(false);
    expect(await hasDock(ctx, w.a.clinicId, 'no-such-dock')).toBe(false);
  });

  it('an override can switch a plan dock off, and a non-plan dock on', async () => {
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    // world.ts gives each clinic an override enabling tv-board (not in the plan).
    expect(await hasDock(ctx, w.a.clinicId, 'tv-board')).toBe(true);
    await owner`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                VALUES (${w.a.clinicId}, 'fee-tally', false, 'override')`;
    expect(await hasDock(ctx, w.a.clinicId, 'fee-tally')).toBe(false);
  });

  it('an expired trial override is ignored', async () => {
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    await owner`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, expires_at)
                VALUES (${w.a.clinicId}, 'analytics', true, 'trial', now() - interval '1 day')`;
    expect(await hasDock(ctx, w.a.clinicId, 'analytics')).toBe(false);
    await owner`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, expires_at)
                VALUES (${w.a.clinicId}, 'lab-lite', true, 'trial', now() + interval '1 day')`;
    expect(await hasDock(ctx, w.a.clinicId, 'lab-lite')).toBe(true);
  });

  it('a cancelled or ended subscription gives no plan docks', async () => {
    await owner`UPDATE clinic_subscriptions SET status = 'cancelled' WHERE clinic_id = ${w.b.clinicId}`;
    try {
      expect(
        await hasDock(
          { userId: w.b.ownerId, clinicId: w.b.clinicId },
          w.b.clinicId,
          'reception-queue',
        ),
      ).toBe(false);
    } finally {
      await owner`UPDATE clinic_subscriptions SET status = 'active' WHERE clinic_id = ${w.b.clinicId}`;
    }
  });

  it("cannot be used to probe another clinic's entitlements", async () => {
    expect(
      await hasDock(
        { userId: w.a.ownerId, clinicId: w.a.clinicId },
        w.b.clinicId,
        'reception-queue',
      ),
    ).toBe(false);
    expect(
      await hasDock(
        { userId: w.a.ownerId, clinicId: w.b.clinicId },
        w.b.clinicId,
        'reception-queue',
      ),
    ).toBe(false);
  });
});

describe(`dock table ${TABLE}`, () => {
  const countAs = (clinicCtx: { userId: string; clinicId: string }) =>
    asRole(
      app,
      clinicCtx,
      async (q) => (await q.unsafe(`SELECT count(*)::int AS n FROM public.${TABLE}`))[0]?.n,
    );

  it('is denied entirely while the clinic lacks the dock', async () => {
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    expect(await countAs(ctx)).toBe(0);
    const ins = await asRole(app, ctx, (q) =>
      attempt(q, `INSERT INTO public.${TABLE} (clinic_id, body) VALUES ($1, 'x')`, [w.a.clinicId]),
    );
    expect(ins.code).toBe('42501');
  });

  it('opens for the clinic once the dock is enabled, and still hides Clinic B', async () => {
    await owner`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                VALUES (${w.a.clinicId}, ${DOCK}, true, 'override')`;
    await owner`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                VALUES (${w.b.clinicId}, ${DOCK}, true, 'override')`;
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    const res = await asRole(app, ctx, async (q) => ({
      rows: await q.unsafe(`SELECT clinic_id FROM public.${TABLE}`),
      insOwn: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, body) VALUES ($1, 'mine')`,
        [w.a.clinicId],
      ),
      insB: await attempt(
        q,
        `INSERT INTO public.${TABLE} (clinic_id, body) VALUES ($1, 'theirs')`,
        [w.b.clinicId],
      ),
      updB: await attempt(q, `UPDATE public.${TABLE} SET body = 'hijack' WHERE clinic_id = $1`, [
        w.b.clinicId,
      ]),
      delB: await attempt(q, `DELETE FROM public.${TABLE} WHERE clinic_id = $1`, [w.b.clinicId]),
    }));
    expect(res.rows.every((r) => r.clinic_id === w.a.clinicId)).toBe(true);
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.insOwn.ok).toBe(true);
    expect(res.insB.code).toBe('42501');
    expect(res.updB.count).toBe(0);
    expect(res.delB.count).toBe(0);
    const [b] = await owner.unsafe(`SELECT body FROM public.${TABLE} WHERE clinic_id = $1`, [
      w.b.clinicId,
    ]);
    expect(b?.body).toBe('note b');
  });

  it('closes again when the dock is switched off', async () => {
    await owner`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    expect(await countAs({ userId: w.a.ownerId, clinicId: w.a.clinicId })).toBe(0);
  });
});

describe('app.enable_dock_rls() guards', () => {
  it('rejects a table without the dk_<dock>_ prefix or without clinic_id', async () => {
    await owner.unsafe('CREATE TABLE IF NOT EXISTS public.dk_test_notes_noclinic (id int)');
    await expect(
      owner`SELECT app.enable_dock_rls('public.patients'::regclass, ${DOCK})`,
    ).rejects.toThrow(/must be public\.dk_test_notes_/);
    await expect(
      owner`SELECT app.enable_dock_rls('public.dk_test_notes_noclinic'::regclass, ${DOCK})`,
    ).rejects.toThrow(/needs clinic_id/);
    await owner.unsafe('DROP TABLE public.dk_test_notes_noclinic');
  });
});
