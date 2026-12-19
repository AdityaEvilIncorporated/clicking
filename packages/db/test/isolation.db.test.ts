import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appSql, asRole, attempt, buildWorld, deniedOrNoop, ownerSql, type World } from './world';

/*
 * Cross-clinic isolation (AGENTS A1.2, T-005): signed in as Clinic A's OWNER (the most privileged
 * clinic role), nothing in Clinic B can be read, inserted, updated or deleted, on every
 * clinic-scoped table. Every attempt is checked twice: as clinic_app (refused or 0 rows) and
 * afterwards as the owner role (Clinic B's rows are byte-for-byte unchanged).
 */

const owner = ownerSql();
const app = appSql();
let w: World;

afterAll(async () => {
  await Promise.all([owner.end(), app.end()]);
});

beforeAll(async () => {
  w = await buildWorld(owner);
});

interface TableCase {
  table: string;
  /** A column list + values for a row claiming to belong to Clinic B (valid in every other way). */
  insertB: (w: World) => { cols: string[]; vals: unknown[] };
  /** Column that a harmless UPDATE rewrites to itself. */
  touch: string;
}

const CLINIC_TABLES: TableCase[] = [
  {
    table: 'patients',
    insertB: (x) => ({
      cols: ['clinic_id', 'phone', 'full_name'],
      vals: [x.b.clinicId, '+919000099999', 'Test Intruder'],
    }),
    touch: 'full_name',
  },
  {
    table: 'consents',
    insertB: (x) => ({
      cols: [
        'clinic_id',
        'patient_id',
        'purpose',
        'granted',
        'notice_version',
        'language',
        'recorded_by',
      ],
      vals: [x.b.clinicId, x.b.patientId, 'whatsapp_rx', true, '2026-12-v1', 'en', x.a.ownerId],
    }),
    touch: 'granted',
  },
  {
    table: 'encounters',
    insertB: (x) => ({
      cols: ['clinic_id', 'patient_id', 'token_number', 'status', 'queue_position'],
      vals: [x.b.clinicId, x.b.patientId, 99, 'waiting', 1],
    }),
    touch: 'token_number',
  },
  {
    table: 'prescriptions',
    insertB: (x) => ({
      cols: ['clinic_id', 'encounter_id', 'version', 'status', 'structured_rx'],
      vals: [x.b.clinicId, x.b.encounterId, 99, 'draft', { medications: [] }],
    }),
    touch: 'structured_rx',
  },
  {
    table: 'event_outbox',
    insertB: (x) => ({
      cols: ['clinic_id', 'type', 'idempotency_key', 'payload'],
      vals: [
        x.b.clinicId,
        'encounter.created',
        'intruder-key-0001',
        { encounter_id: x.b.encounterId },
      ],
    }),
    touch: 'attempts',
  },
  {
    table: 'audit_logs',
    insertB: (x) => ({
      cols: ['clinic_id', 'actor_user_id', 'action', 'entity_type'],
      vals: [x.b.clinicId, x.a.ownerId, 'test.intrude', 'patient'],
    }),
    touch: 'action',
  },
  {
    table: 'usage_meters',
    insertB: (x) => ({
      cols: ['clinic_id', 'dock_id', 'meter_key', 'period_start'],
      vals: [x.b.clinicId, 'reception-queue', 'intruder', '2026-12-01'],
    }),
    touch: 'used',
  },
  {
    table: 'clinic_memberships',
    insertB: (x) => ({
      cols: ['clinic_id', 'user_id', 'role'],
      vals: [x.b.clinicId, x.a.ownerId, 'owner'],
    }),
    touch: 'active',
  },
  {
    table: 'clinic_subscriptions',
    insertB: (x) => ({
      cols: ['clinic_id', 'plan_id', 'status'],
      vals: [x.b.clinicId, x.planId, 'cancelled'],
    }),
    touch: 'status',
  },
  {
    table: 'clinic_dock_overrides',
    insertB: (x) => ({
      cols: ['clinic_id', 'dock_id', 'enabled', 'source'],
      vals: [x.b.clinicId, 'quick-dictate', true, 'override'],
    }),
    touch: 'enabled',
  },
  {
    table: 'dock_requests',
    insertB: (x) => ({
      cols: ['clinic_id', 'dock_id', 'requested_by', 'status'],
      vals: [x.b.clinicId, 'appointments', x.a.ownerId, 'open'],
    }),
    touch: 'note',
  },
  {
    table: 'drugs_master',
    insertB: (x) => ({
      cols: ['clinic_id', 'brand_name', 'generic_salt', 'source'],
      vals: [x.b.clinicId, 'Testcillin', 'testcillin', 'custom'],
    }),
    touch: 'brand_name',
  },
  {
    table: 'doctor_formulary',
    insertB: (x) => ({
      cols: ['clinic_id', 'doctor_id', 'drug_id'],
      vals: [x.b.clinicId, x.b.ownerId, x.b.drugId],
    }),
    touch: 'use_count',
  },
  {
    table: 'feature_flags',
    insertB: (x) => ({
      cols: ['clinic_id', 'key', 'enabled'],
      vals: [x.b.clinicId, 'intruder.flag', true],
    }),
    touch: 'enabled',
  },
];

async function snapshot(table: string, clinicId: string): Promise<string> {
  const rows = await owner.unsafe(
    `SELECT to_jsonb(t) AS r FROM public.${table} t WHERE clinic_id = $1 ORDER BY to_jsonb(t)::text`,
    [clinicId],
  );
  return JSON.stringify(rows.map((r) => r.r));
}

describe('every clinic-scoped table: Clinic A cannot touch Clinic B', () => {
  it('covers every table with a clinic_id column (except the clinics table, tested below)', async () => {
    // dk_<dock>_* tables are covered by each dock's own isolation test and the check below.
    const rows = await owner<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'clinic_id' AND table_name NOT LIKE 'dk\\_%'
      ORDER BY table_name`;
    expect(rows.map((r) => r.table_name).sort()).toEqual(CLINIC_TABLES.map((t) => t.table).sort());
  });

  it('every dk_ table (core and dock migrations) has forced RLS and only the has_dock policy', async () => {
    const tables = await owner<
      { relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; policies: string[] }[]
    >`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             coalesce(array_agg(p.policyname::text) FILTER (WHERE p.policyname IS NOT NULL), '{}') AS policies
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'dk\\_%'
       GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity`;
    for (const t of tables) {
      expect(t, t.relname).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
      expect(t.policies, t.relname).toEqual(['dock_isolation']);
    }
  });

  for (const tc of CLINIC_TABLES) {
    describe(tc.table, () => {
      it('has Clinic B rows to protect, and A can see its own', async () => {
        const [bRows] = await owner.unsafe(
          `SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id = $1`,
          [w.b.clinicId],
        );
        expect(bRows?.n).toBeGreaterThan(0);
        const own = await asRole(app, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
          q.unsafe(`SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id = $1`, [
            w.a.clinicId,
          ]),
        );
        expect(own[0]?.n).toBeGreaterThan(0);
      });

      it('cannot read B rows', async () => {
        const res = await asRole(
          app,
          { userId: w.a.ownerId, clinicId: w.a.clinicId },
          async (q) => ({
            byId: await q.unsafe(
              `SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id = $1`,
              [w.b.clinicId],
            ),
            all: await q.unsafe(
              `SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id IS DISTINCT FROM $1`,
              [w.a.clinicId],
            ),
          }),
        );
        expect(res.byId[0]?.n).toBe(0);
        // Only shared global rows (clinic_id NULL) may show up besides A's own.
        const [globals] = await owner.unsafe(
          `SELECT count(*)::int AS n FROM public.${tc.table} WHERE clinic_id IS NULL`,
        );
        expect(res.all[0]?.n).toBeLessThanOrEqual(globals?.n ?? 0);
      });

      it('cannot insert a row into B', async () => {
        const before = await snapshot(tc.table, w.b.clinicId);
        const { cols, vals } = tc.insertB(w);
        const placeholders = vals.map((_, i) => `$${i + 1}`).join(', ');
        const r = await asRole(app, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
          attempt(
            q,
            `INSERT INTO public.${tc.table} (${cols.join(', ')}) VALUES (${placeholders})`,
            vals,
          ),
        );
        expect(r.ok).toBe(false);
        expect(r.code).toBe('42501'); // RLS WITH CHECK or missing grant, never a constraint error
        expect(await snapshot(tc.table, w.b.clinicId)).toBe(before);
      });

      it('cannot update B rows, or move its own rows into B', async () => {
        const beforeB = await snapshot(tc.table, w.b.clinicId);
        const beforeA = await snapshot(tc.table, w.a.clinicId);
        const res = await asRole(
          app,
          { userId: w.a.ownerId, clinicId: w.a.clinicId },
          async (q) => ({
            touchB: await attempt(
              q,
              `UPDATE public.${tc.table} SET ${tc.touch} = ${tc.touch} WHERE clinic_id = $1`,
              [w.b.clinicId],
            ),
            moveA: await attempt(
              q,
              `UPDATE public.${tc.table} SET clinic_id = $1 WHERE clinic_id = $2`,
              [w.b.clinicId, w.a.clinicId],
            ),
          }),
        );
        expect(deniedOrNoop(res.touchB)).toBe(true);
        expect(deniedOrNoop(res.moveA)).toBe(true);
        expect(await snapshot(tc.table, w.b.clinicId)).toBe(beforeB);
        expect(await snapshot(tc.table, w.a.clinicId)).toBe(beforeA);
      });

      it('cannot delete B rows', async () => {
        const before = await snapshot(tc.table, w.b.clinicId);
        const r = await asRole(app, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
          attempt(q, `DELETE FROM public.${tc.table} WHERE clinic_id = $1`, [w.b.clinicId]),
        );
        expect(deniedOrNoop(r)).toBe(true);
        expect(await snapshot(tc.table, w.b.clinicId)).toBe(before);
      });
    });
  }
});

describe('clinics table', () => {
  it('A sees only its own clinic; cannot create, update or delete clinics it does not own', async () => {
    const res = await asRole(app, { userId: w.a.ownerId, clinicId: w.a.clinicId }, async (q) => ({
      readB: await q`SELECT count(*)::int AS n FROM clinics WHERE id = ${w.b.clinicId}`,
      readA: await q`SELECT count(*)::int AS n FROM clinics WHERE id = ${w.a.clinicId}`,
      insert: await attempt(
        q,
        `INSERT INTO clinics (name, slug, data_region) VALUES ('Test X', 'test-x-intruder', 'ap-mumbai-1')`,
      ),
      updateB: await attempt(q, `UPDATE clinics SET name = 'Hijacked' WHERE id = $1`, [
        w.b.clinicId,
      ]),
      deleteB: await attempt(q, `DELETE FROM clinics WHERE id = $1`, [w.b.clinicId]),
    }));
    expect(res.readB[0]?.n).toBe(0);
    expect(res.readA[0]?.n).toBe(1);
    expect(res.insert.code).toBe('42501');
    expect(deniedOrNoop(res.updateB)).toBe(true);
    expect(deniedOrNoop(res.deleteB)).toBe(true);
    const [b] = await owner`SELECT name FROM clinics WHERE id = ${w.b.clinicId}`;
    expect(b?.name).toBe('Test Clinic B');
  });

  it('cannot change data_region to a non-India region even as owner', async () => {
    const r = await asRole(app, { userId: w.a.ownerId, clinicId: w.a.clinicId }, (q) =>
      attempt(q, `UPDATE clinics SET data_region = 'us-east-1' WHERE id = $1`, [w.a.clinicId]),
    );
    expect(r.ok).toBe(false); // no column grant on data_region; the CHECK would also refuse it
  });
});

describe('users across clinics', () => {
  it('A sees its own staff but not Clinic B staff, and sees no auth tables at all', async () => {
    const res = await asRole(app, { userId: w.a.ownerId, clinicId: w.a.clinicId }, async (q) => ({
      own: await q`SELECT count(*)::int AS n FROM users WHERE id IN (${w.a.ownerId}, ${w.a.doctorId})`,
      other:
        await q`SELECT count(*)::int AS n FROM users WHERE id IN (${w.b.ownerId}, ${w.b.doctorId})`,
      sessions: await attempt(q, 'SELECT * FROM sessions'),
      accounts: await attempt(q, 'SELECT * FROM accounts'),
      updateB: await attempt(q, `UPDATE users SET full_name = 'Hijacked' WHERE id = $1`, [
        w.b.ownerId,
      ]),
    }));
    expect(res.own[0]?.n).toBe(2);
    expect(res.other[0]?.n).toBe(0);
    expect(res.sessions.code).toBe('42501');
    expect(res.accounts.code).toBe('42501');
    expect(deniedOrNoop(res.updateB)).toBe(true);
  });
});
