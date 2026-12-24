import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, attempt, buildWorld, openStack, refreshMirror, type World } from './world';

/*
 * has_dock() and the dk_<dock>_* isolation template (AGENTS A1.2), across the D-024 split:
 * entitlements are decided in the control plane, the patient DB's has_dock() reads the mirrored
 * clinic_docks_cache. Every control-plane change below is followed by the mirror refresh
 * (refreshMirror = the sync worker's path) before the patient DB is asked. A throwaway dock table
 * is created with app.enable_dock_rls(), exactly as T-006's generator emits it.
 */

const s = openStack();
const owner = s.patient;
const control = s.control;
const app = s.patientApp;
let w: World;
const DOCK = 'test-notes';
const TABLE = 'dk_test_notes_items';

beforeAll(async () => {
  w = await buildWorld(s);
  await control`INSERT INTO docks (id, name, tier, description)
              VALUES (${DOCK}, 'Test notes', 'shell', 'Test-only dock') ON CONFLICT DO NOTHING`;
  await owner.unsafe(`
    CREATE TABLE IF NOT EXISTS public.${TABLE} (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id uuid NOT NULL REFERENCES clinic_mirror (clinic_id),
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
  await s.end();
});

const refreshA = () => refreshMirror(s, w.a.clinicId);
const refreshB = () => refreshMirror(s, w.b.clinicId);
/** The control plane's own answer (the source of truth the dock-sdk adapter uses). */
const controlHasDock = (
  ctx: { userId: string; clinicId: string },
  clinicId: string,
  dock: string,
) =>
  asRole(
    s.controlApp,
    ctx,
    async (q) => (await q`SELECT app.has_dock(${clinicId}, ${dock}) AS v`)[0]?.v as boolean,
  );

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
    expect(await hasDock(ctx, w.a.clinicId, 'fee-tally')).toBe(true);
    await control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                VALUES (${w.a.clinicId}, 'fee-tally', false, 'override')`;
    // Control plane says off at once; the patient DB follows after the refresh.
    expect(await controlHasDock(ctx, w.a.clinicId, 'fee-tally')).toBe(false);
    await refreshA();
    expect(await hasDock(ctx, w.a.clinicId, 'fee-tally')).toBe(false);
  });

  it('an expired trial override is ignored', async () => {
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    await control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, expires_at)
                VALUES (${w.a.clinicId}, 'analytics', true, 'trial', now() - interval '1 day')`;
    await control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, expires_at)
                VALUES (${w.a.clinicId}, 'lab-lite', true, 'trial', now() + interval '1 day')`;
    await refreshA();
    expect(await hasDock(ctx, w.a.clinicId, 'analytics')).toBe(false);
    expect(await hasDock(ctx, w.a.clinicId, 'lab-lite')).toBe(true);
  });

  it('a trial that expires turns the dock off in the patient DB by the clock, without a refresh', async () => {
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    await control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source, expires_at)
                VALUES (${w.a.clinicId}, 'mini-pharmacy', true, 'trial', now() + interval '1500 milliseconds')`;
    await refreshA();
    expect(await hasDock(ctx, w.a.clinicId, 'mini-pharmacy')).toBe(true);
    await new Promise((r) => setTimeout(r, 1800));
    expect(await hasDock(ctx, w.a.clinicId, 'mini-pharmacy')).toBe(false);
  });

  it('a cancelled or ended subscription gives no plan docks', async () => {
    await control`UPDATE clinic_subscriptions SET status = 'cancelled' WHERE clinic_id = ${w.b.clinicId}`;
    try {
      await refreshB();
      expect(
        await hasDock(
          { userId: w.b.ownerId, clinicId: w.b.clinicId },
          w.b.clinicId,
          'reception-queue',
        ),
      ).toBe(false);
    } finally {
      await control`UPDATE clinic_subscriptions SET status = 'active' WHERE clinic_id = ${w.b.clinicId}`;
      await refreshB();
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
    await control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                VALUES (${w.a.clinicId}, ${DOCK}, true, 'override')`;
    await control`INSERT INTO clinic_dock_overrides (clinic_id, dock_id, enabled, source)
                VALUES (${w.b.clinicId}, ${DOCK}, true, 'override')`;
    await refreshA();
    await refreshB();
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

  it('dock switched off in the control plane → patient RLS hides the dk_ rows after the refresh', async () => {
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    expect(await countAs(ctx)).toBeGreaterThan(0);
    await control`UPDATE clinic_dock_overrides SET enabled = false WHERE clinic_id = ${w.a.clinicId} AND dock_id = ${DOCK}`;
    await refreshA();
    expect(await countAs(ctx)).toBe(0);
    const ins = await asRole(app, ctx, (q) =>
      attempt(q, `INSERT INTO public.${TABLE} (clinic_id, body) VALUES ($1, 'x')`, [w.a.clinicId]),
    );
    expect(ins.code).toBe('42501');
    // Clinic B (still on) is unaffected.
    expect(await countAs({ userId: w.b.ownerId, clinicId: w.b.clinicId })).toBeGreaterThan(0);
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

describe('app.keep_dock_records_readable() (T-123)', () => {
  it('takes only a table that enable_dock_rls() has locked down, from the migration owner', async () => {
    await owner.unsafe(
      'CREATE TABLE IF NOT EXISTS public.dk_test_notes_open (clinic_id uuid NOT NULL)',
    );
    for (const table of ['patients', 'dk_test_notes_open']) {
      await expect(
        owner`SELECT app.keep_dock_records_readable(${`public.${table}`}::regclass)`,
      ).rejects.toThrow(/needs app\.enable_dock_rls\(\) first/);
    }
    await owner.unsafe('DROP TABLE public.dk_test_notes_open');
    const ctx = { userId: w.a.ownerId, clinicId: w.a.clinicId };
    const asApp = await asRole(app, ctx, (q) =>
      attempt(q, `SELECT app.keep_dock_records_readable('public.${TABLE}')`),
    );
    expect(asApp.code).toBe('42501');
  });

  it('adds one SELECT policy for clinic_app and leaves dock_isolation as it was', async () => {
    const policies = await owner`
      SELECT tablename, cmd, permissive, roles::text[] AS roles, with_check
        FROM pg_policies WHERE policyname = 'old_records_read'`;
    expect(policies.length).toBeGreaterThan(0);
    for (const p of policies) {
      expect(p).toMatchObject({
        cmd: 'SELECT',
        permissive: 'PERMISSIVE',
        roles: ['clinic_app'],
        with_check: null,
      });
    }
    const guarded = await owner<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_policies
       WHERE policyname = 'dock_isolation' AND cmd = 'ALL'
         AND tablename IN (SELECT tablename FROM pg_policies WHERE policyname = 'old_records_read')
         AND qual LIKE '%has_dock%' AND with_check LIKE '%has_dock%'`;
    expect(guarded[0]?.n).toBe(policies.length);
  });
});
